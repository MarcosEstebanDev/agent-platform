import {
  AgentRunner,
  DEFAULT_BUDGET,
  type AgentBudget,
  type AgentEvent,
  type AgentResult,
} from '../domain/agent-runner.js';
import type { LlmPort } from '../domain/ports/llm.port.js';
import type { ExportOptions, SandboxPort } from '../domain/ports/sandbox.port.js';
import { parseReview, reviewFeedback, reviewTask } from '../domain/review.js';
import { REVIEWER } from '../domain/roles.js';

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

export interface DevelopInput {
  llm: LlmPort;
  sandbox: SandboxPort;
  budget: Partial<AgentBudget>;
  /** Desde cuando corre la corrida: el reloj del presupuesto ya venia andando. */
  startedAt: number;
  review: ReviewConfig;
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
  totals: { iterations: number; input: number; output: number };
  /** Rondas de revision que corrieron. 0 con el Reviewer apagado. */
  reviewRounds: number;
}

/**
 * Developer, y si esta prendido, Reviewer y vuelta (ADR 0022).
 *
 * Vive aparte de RunTicketUseCase para que el eval (spec 008) corra
 * EXACTAMENTE este ciclo: un eval con su propia copia mediria otra cosa.
 */
export async function developWithReview(input: DevelopInput): Promise<DevelopOutcome> {
  const { llm, sandbox, budget, startedAt, review, persist } = input;
  const totals = { iterations: 0, input: 0, output: 0 };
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
    return r;
  };

  if (review.enabled) await persist({ type: 'phase', role: 'developer', round: 1 });
  let result = await runRole(input.task, { seededFiles: input.seededFiles });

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

      await persist({ type: 'phase', role: 'developer', round: round + 1 });
      result = await runRole(`${input.task}\n\n${reviewFeedback(verdict)}`, {
        seededFiles: input.seededFiles,
      });
      if (result.reason !== 'completed') break;
    }
  }

  return { result, totals, reviewRounds };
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
