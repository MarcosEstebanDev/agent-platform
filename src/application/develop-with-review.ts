import {
  AgentRunner,
  DEFAULT_BUDGET,
  mergeUsage,
  type UsageByModel,
  type AgentBudget,
  type AgentEvent,
  type AgentResult,
} from '../domain/agent-runner.js';
import type { LlmPort } from '../domain/ports/llm.port.js';
import type { ExportOptions, SandboxPort } from '../domain/ports/sandbox.port.js';
import {
  acceptQaFiles,
  parseQaOutput,
  qaFeedback,
  qaTask,
  QA_DIR,
  QA_TEST_COMMAND,
  type QaTestFile,
} from '../domain/qa.js';
import { parseReview, reviewFeedback, reviewTask } from '../domain/review.js';
import { QA, REVIEWER } from '../domain/roles.js';

/**
 * El Reviewer antes del PR (fase 4a, ADR 0022). Apagado por default: se
 * prende cuando el eval muestra que mejora lo que llega a CI.
 */
export interface ReviewConfig {
  enabled: boolean;
  /** Rondas de revision. Con 2: dev, review, dev, review, y al PR igual. */
  maxRounds: number;
  /**
   * Modelo del Reviewer, si es otro que el del Developer (REVIEW_LLM_*). Un
   * Developer chico revisado por uno grande es donde el eval busca valor.
   */
  llm?: LlmPort;
}

export const DEFAULT_REVIEW: ReviewConfig = { enabled: false, maxRounds: 2 };

/**
 * QA antes del Developer (fase 4b, ADR 0026). Apagado por default, igual que
 * el Reviewer: se prende cuando el eval muestra que mejora lo que llega a CI.
 */
export interface QaConfig {
  enabled: boolean;
  /** Corridas de los tests de QA. Con 2: dev, qa, dev, qa, y al PR igual. */
  maxRounds: number;
  /** Modelo de QA, si es otro que el del Developer (QA_LLM_*). */
  llm?: LlmPort;
}

export const DEFAULT_QA: QaConfig = { enabled: false, maxRounds: 2 };

export interface DevelopInput {
  llm: LlmPort;
  sandbox: SandboxPort;
  budget: Partial<AgentBudget>;
  /** Desde cuando corre la corrida: el reloj del presupuesto ya venia andando. */
  startedAt: number;
  review: ReviewConfig;
  /** Opcional para no tocar a quien no usa QA: sin esto, apagado. */
  qa?: QaConfig;
  /**
   * Los tests de QA de un intento anterior del mismo ticket. Si hay, QA no
   * corre otra vez (ADR 0027): mismos tests en cada intento, y sin tokens.
   */
  previousAcceptance?: readonly QaTestFile[];
  /** La tarea completa para el Developer (con workspace y feedback de CI). */
  task: string;
  /** La tarea tal como la escribio el humano: es contra lo que se revisa. */
  ticketTask: string;
  seededFiles: readonly string[];
  exportOptions: ExportOptions;
  persist: (event: AgentEvent) => Promise<void>;
}

export interface DevelopOutcome {
  /** El ultimo Developer: es el que define como termino la corrida. */
  result: AgentResult;
  totals: { iterations: number; input: number; output: number; byModel: UsageByModel };
  /** Rondas de revision que corrieron. 0 con el Reviewer apagado. */
  reviewRounds: number;
  /** Corridas de los tests de QA. 0 con QA apagado o sin tests. */
  qaRounds: number;
}

/**
 * Developer, y si esta prendido, Reviewer y vuelta (ADR 0022).
 *
 * Vive aparte de RunTicketUseCase para que el eval (spec 008) corra
 * EXACTAMENTE este ciclo: un eval con su propia copia mediria otra cosa.
 */
export async function developWithReview(input: DevelopInput): Promise<DevelopOutcome> {
  const { llm, sandbox, budget, startedAt, review, persist } = input;
  const totals = { iterations: 0, input: 0, output: 0, byModel: {} as UsageByModel };
  let reviewRounds = 0;

  // Cada rol corre con lo que QUEDA del presupuesto de la corrida: el
  // Reviewer no tiene un techo aparte, gasta del mismo.
  const runRole = async (
    prompt: string,
    context: Parameters<AgentRunner['run']>[2],
    model: LlmPort = llm,
  ): Promise<AgentResult> => {
    const techo = budget.maxWallClockMs ?? DEFAULT_BUDGET.maxWallClockMs;
    const tokens = budget.maxTokens ?? DEFAULT_BUDGET.maxTokens;
    const r = await new AgentRunner(model, sandbox, {
      ...budget,
      maxWallClockMs: Math.max(techo - (Date.now() - startedAt), 0),
      maxTokens: Math.max(tokens - totals.input - totals.output, 0),
    }).run(prompt, (event) => void persist(event), context);
    totals.iterations += r.iterations;
    totals.input += r.usage.input;
    totals.output += r.usage.output;
    mergeUsage(totals.byModel, r.usageByModel);
    return r;
  };

  const qa = input.qa ?? DEFAULT_QA;
  let qaRounds = 0;
  // Las rondas del Developer se cuentan de corrido, venga de QA o del Reviewer.
  let devRound = 1;

  // QA escribe ANTES que el Developer, sin implementacion que mirar, y sus
  // tests salen del workspace antes de que el Developer arranque (ADR 0026).
  const acceptance = qa.enabled ? await writeAcceptanceTests(input, qa, runRole) : [];

  const phased = review.enabled || qa.enabled;
  if (phased) await persist({ type: 'phase', role: 'developer', round: devRound });
  let result = await runRole(input.task, { seededFiles: input.seededFiles });

  // Los tests de QA se corren sobre un Developer que termino. Al Developer le
  // vuelve QUE fallo y por que, nunca el test: si lo viera, lo copiaria.
  if (acceptance.length > 0 && result.reason === 'completed') {
    for (let round = 1; round <= qa.maxRounds; round++) {
      qaRounds = round;
      const outcome = await runAcceptanceTests(sandbox, acceptance);
      await persist({ type: 'qa', round, ...outcome });
      if (outcome.failed === 0 || round === qa.maxRounds) break;

      devRound += 1;
      await persist({ type: 'phase', role: 'developer', round: devRound, cause: 'qa' });
      result = await runRole(`${input.task}\n\n${qaFeedback(outcome)}`, {
        seededFiles: input.seededFiles,
      });
      if (result.reason !== 'completed') break;
    }
  }

  // El que revisa no es el que escribio (ADR 0007). Solo sobre un Developer
  // que termino: revisar un trabajo cortado por presupuesto es gastar mas en
  // algo que igual no va a PR.
  if (review.enabled && result.reason === 'completed') {
    for (let round = 1; round <= review.maxRounds; round++) {
      const changes = await sandbox.exportFiles(input.exportOptions);
      if (changes.files.length === 0 && changes.deleted.length === 0) break;

      await persist({ type: 'phase', role: 'reviewer', round });
      reviewRounds = round;
      const reviewed = await runRole(
        reviewTask(input.ticketTask, {
          files: changes.files.map((f) => f.path),
          deleted: changes.deleted,
        }),
        { role: REVIEWER },
        review.llm ?? llm,
      );
      // Un Reviewer cortado por presupuesto no frena el PR: CI decide.
      if (reviewed.reason !== 'completed') break;
      const verdict = parseReview(reviewed.output ?? null, proseOf(reviewed));
      await persist({ type: 'review', round, ...verdict });
      if (verdict.verdict === 'approve' || round === review.maxRounds) break;

      devRound += 1;
      await persist({ type: 'phase', role: 'developer', round: devRound, cause: 'review' });
      result = await runRole(`${input.task}\n\n${reviewFeedback(verdict)}`, {
        seededFiles: input.seededFiles,
      });
      if (result.reason !== 'completed') break;
    }
  }

  return { result, totals, reviewRounds, qaRounds };
}

type RunRole = (
  prompt: string,
  context: Parameters<AgentRunner['run']>[2],
  model?: LlmPort,
) => Promise<AgentResult>;

const QA_ABS = `/workspace/${QA_DIR}`;

/**
 * QA escribe sus tests y el orquestador se los lleva: los lee, los guarda en
 * memoria y borra el directorio. Asi el Developer no los encuentra ni con
 * bash, y no terminan en el PR (ADR 0026).
 */
async function writeAcceptanceTests(
  input: DevelopInput,
  qa: QaConfig,
  runRole: RunRole,
): Promise<QaTestFile[]> {
  const { sandbox, persist } = input;

  const previous = acceptQaFiles(input.previousAcceptance ?? []);
  if (previous.length > 0) {
    await persist({
      type: 'qa_tests',
      files: previous.map((f) => f.path),
      summary: 'Los tests de QA del intento anterior del ticket.',
      reused: true,
      tests: previous,
    });
    return previous;
  }

  await persist({ type: 'phase', role: 'qa', round: 1 });
  const written = await runRole(
    qaTask(input.ticketTask, input.seededFiles),
    { role: QA, seededFiles: input.seededFiles },
    qa.llm ?? input.llm,
  );

  const listed = await sandbox.exec(
    `cd /workspace && find ${QA_DIR} -type f -name '*.test.mjs' 2>/dev/null`,
  );
  const files: QaTestFile[] = [];
  for (const path of listed.stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
    files.push({ path, content: await sandbox.readFile(`/workspace/${path}`) });
  }
  await sandbox.exec(`rm -rf ${QA_ABS}`);

  const accepted = acceptQaFiles(files);
  const summary = typeof written.output?.summary === 'string' ? written.output.summary.trim() : '';
  await persist({
    type: 'qa_tests',
    files: accepted.map((f) => f.path),
    summary: summary.slice(0, 500),
    ...(accepted.length === 0 ? { missing: true } : { tests: accepted }),
  });
  return accepted;
}

/** Pone los tests, los corre y los vuelve a sacar: nunca quedan para el Developer ni el export. */
async function runAcceptanceTests(sandbox: SandboxPort, files: readonly QaTestFile[]) {
  await sandbox.exec(`rm -rf ${QA_ABS}`);
  try {
    for (const f of files) await sandbox.writeFile(`/workspace/${f.path}`, f.content);
    const r = await sandbox.exec(QA_TEST_COMMAND);
    return parseQaOutput(r.stdout);
  } finally {
    await sandbox.exec(`rm -rf ${QA_ABS}`);
  }
}

/**
 * Lo que el Reviewer escribió al cerrar cada turno sin tool calls: antes y
 * después del aviso del ADR 0024. Los textos que acompañan una tool call son
 * narración ("voy a correr los tests"), no revisión.
 */
function proseOf(result: AgentResult): string {
  return result.transcript
    .filter((m) => m.role === 'assistant' && !m.toolCalls?.length && typeof m.content === 'string')
    .map((m) => (m.content as string).trim())
    .filter(Boolean)
    .join('\n\n');
}
