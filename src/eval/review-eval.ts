/**
 * Eval de las fases 4a y 4b (specs 008 y 009): ¿el Reviewer o QA mejoran lo
 * que llega a CI?
 *
 * Cada caso de eval/review/cases corre en tres modos sobre el repo destino
 * real (sin ayuda, con Reviewer, con QA), usando el MISMO ciclo que la plataforma
 * (developWithReview). Despues se copian los tests de aceptacion ocultos
 * —que el agente nunca vio— y se corren en el mismo sandbox.
 *
 * Sin PRs ni tickets: no ensucia el repo destino ni la base.
 *
 * Reanudable: cada corrida deja su JSON en eval/review/results/. Volver a
 * correr saltea las que ya estan (el free tier de Groq tiene cuota diaria).
 *
 *   npm run eval:review                 todo
 *   npm run eval:review -- divide clamp solo esos casos
 *
 * Perfiles (EVAL_PROFILE, default "groq"): cada uno con su carpeta de
 * resultados. EVAL_DEV_* y EVAL_REVIEW_* (MODEL, BASE_URL, API_KEY) cambian
 * el modelo de cada rol; sin ellos, los dos usan LLM_*. Ej. eval 2:
 *   EVAL_PROFILE=qwen-dev EVAL_DEV_MODEL=qwen2.5-coder:7b
 *   EVAL_DEV_BASE_URL=http://localhost:11434/v1 EVAL_DEV_API_KEY=ollama
 */
import { mkdirSync, readdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { developWithReview } from '../application/develop-with-review.js';
import type { AgentEvent } from '../domain/agent-runner.js';
import { LlmUnavailableError, type LlmPort } from '../domain/ports/llm.port.js';
import { parseQaOutput } from '../domain/qa.js';
import { composeTask } from '../domain/ticket.js';
import { describeWorkspace } from '../domain/workspace.js';
import { OpenAiCompatibleAdapter } from '../infrastructure/llm/openai-compatible.adapter.js';
import { GitHubRestAdapter } from '../infrastructure/github/github-rest.adapter.js';
import { DockerSandbox } from '../infrastructure/sandbox/docker.sandbox.js';

const ROOT = join(import.meta.dirname, '../../eval/review');
const CASES = join(ROOT, 'cases');
const PROFILE = (process.env.EVAL_PROFILE ?? 'groq').replace(/[^a-z0-9-]/gi, '');
const RESULTS = join(ROOT, 'results', PROFILE);

const MODES = ['sin-reviewer', 'con-reviewer', 'con-qa'] as const;
type Mode = (typeof MODES)[number];

interface RunResult {
  case: string;
  mode: Mode;
  model: string;
  reviewerModel?: string;
  qaModel?: string;
  hiddenPassed: boolean;
  hiddenSummary: string;
  outcome: string;
  reviewRounds: number;
  verdicts: string[];
  /** Corridas de los tests de QA y cuantos pasaron en cada una (modo con-qa). */
  qaRounds?: number;
  qaRuns?: string[];
  tokens: number;
  seconds: number;
  error?: string;
  /** La cola de la salida de los tests ocultos: el por que de un ❌. */
  hiddenOutput?: string;
  /** Que tests ocultos fallaron y por que (el mismo parser TAP que QA). */
  hiddenFailures?: Array<{ name: string; detail: string }>;
  /** Lo ultimo que escribio cada rol: el por que de un "sin veredicto". */
  lastTexts?: string[];
  at: string;
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Falta ${name} en el entorno`);
  return v;
}

async function runCase(name: string, mode: Mode, archive: Uint8Array, ref: string, repo: string): Promise<RunResult> {
  const task = readFileSync(join(CASES, name, 'task.md'), 'utf8').trim();
  const hidden = readFileSync(join(CASES, name, 'hidden.test.mjs'), 'utf8');
  // Solo el primario, sin respaldo: si Groq cae y contesta un modelo local,
  // la comparacion deja de ser entre las dos configuraciones.
  const llm = roleLlm('EVAL_DEV');
  const reviewerLlm = roleLlm('EVAL_REVIEW');
  const qaLlm = roleLlm('EVAL_QA');
  const qaRuns: string[] = [];
  const sandbox = new DockerSandbox({ install: 'lockfile' });
  const startedAt = Date.now();
  const verdicts: string[] = [];
  const texts: string[] = [];
  const persist = async (e: AgentEvent) => {
    if (e.type === 'text') texts.push(e.text.slice(0, 400));
    // La etiqueta, no el verdict crudo: un 'sin-veredicto' se guarda como
    // approve y el log lo mostraba como si el Reviewer hubiera aprobado.
    const label =
      e.type === 'review' ? (e.missing ? 'sin-veredicto' : e.fromProse ? 'prosa→request_changes' : e.verdict) : null;
    if (label) verdicts.push(label);
    if (e.type === 'qa') {
      qaRuns.push(`${e.passed}/${e.total}`);
      console.log(`    qa#${e.round} ${e.passed}/${e.total}`);
    }
    if (e.type === 'qa_tests') console.log(`    qa_tests ${e.files.length} archivo(s)`);
    if (e.type === 'phase' || e.type === 'review' || e.type === 'done' || e.type === 'finish_nudged') {
      console.log(`    ${e.type}${e.type === 'phase' ? ` ${e.role}#${e.round}` : e.type === 'done' && e.role ? ` ${e.role}` : ''}${label ? ` ${label}` : ''}${'reason' in e ? ` ${e.reason}` : ''}`);
    }
  };

  const base = {
    case: name,
    mode,
    model: llm.modelName,
    ...(mode === 'con-reviewer' ? { reviewerModel: reviewerLlm.modelName } : {}),
    ...(mode === 'con-qa' ? { qaModel: qaLlm.modelName } : {}),
    at: new Date().toISOString(),
  };
  try {
    await sandbox.start();
    const seeded = await sandbox.seedWorkspace(archive);
    const deps = await sandbox.installDependencies();
    const workspace = describeWorkspace({
      repo,
      ref,
      files: seeded.files,
      dependencies: { status: deps.status, offline: deps.offline },
    });
    const out = await developWithReview({
      llm,
      sandbox,
      budget: {},
      startedAt,
      review: { enabled: mode === 'con-reviewer', maxRounds: 2, llm: reviewerLlm },
      qa: { enabled: mode === 'con-qa', maxRounds: 2, llm: qaLlm },
      task: composeTask(task, null, workspace),
      ticketTask: task,
      seededFiles: seeded.files,
      exportOptions: {},
      persist,
    });

    // Recien ahora, con el agente terminado: los tests ocultos.
    await sandbox.writeFile('/workspace/.eval-hidden/hidden.test.mjs', hidden);
    // El archivo explicito: con Node 22, `node --test <carpeta>` no entra a
    // la carpeta y el eval daba ❌ sin haber corrido un solo test.
    const r = await sandbox.exec('node --test --test-reporter=tap .eval-hidden/hidden.test.mjs 2>&1');
    const pass = /# pass (\d+)/.exec(r.stdout)?.[1] ?? /ℹ pass (\d+)/.exec(r.stdout)?.[1] ?? '?';
    const total = /# tests (\d+)/.exec(r.stdout)?.[1] ?? /ℹ tests (\d+)/.exec(r.stdout)?.[1] ?? '?';
    return {
      ...base,
      hiddenPassed: r.exitCode === 0,
      hiddenSummary: `${pass}/${total}`,
      outcome: out.result.reason,
      reviewRounds: out.reviewRounds,
      verdicts,
      ...(mode === 'con-qa' ? { qaRounds: out.qaRounds, qaRuns } : {}),
      tokens: out.totals.input + out.totals.output,
      seconds: Math.round((Date.now() - startedAt) / 1000),
      hiddenOutput: r.stdout.slice(-2000),
      hiddenFailures: parseQaOutput(r.stdout).failures,
      lastTexts: texts.slice(-3),
    };
  } catch (err) {
    return {
      ...base,
      hiddenPassed: false,
      hiddenSummary: '-',
      outcome: 'error',
      reviewRounds: 0,
      verdicts,
      tokens: 0,
      seconds: Math.round((Date.now() - startedAt) / 1000),
      error: err instanceof Error ? err.message.slice(0, 300) : String(err),
    };
  } finally {
    await sandbox.stop();
  }
}

/**
 * El eval encadena corridas pesadas contra el free tier (8.000 tokens por
 * minuto): un 429 no puede tirar una corrida a la basura. Hasta 6 reintentos
 * de 30 s. Solo para el eval: en la plataforma, el 429 sigue yendo al
 * respaldo (ADR 0017).
 */
/** El modelo de un rol: sus EVAL_<ROL>_* o, si no estan, los LLM_* de siempre. */
function roleLlm(prefix: 'EVAL_DEV' | 'EVAL_REVIEW' | 'EVAL_QA'): LlmPort {
  return patient(
    new OpenAiCompatibleAdapter({
      baseUrl: process.env[`${prefix}_BASE_URL`] ?? env('LLM_BASE_URL'),
      apiKey: process.env[`${prefix}_API_KEY`] ?? env('LLM_API_KEY'),
      model: process.env[`${prefix}_MODEL`] ?? process.env.LLM_MODEL ?? 'openai/gpt-oss-120b',
      maxRetryWaitMs: 60_000,
    }),
  );
}

function patient(llm: LlmPort): LlmPort {
  return {
    modelName: llm.modelName,
    async complete(input) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await llm.complete(input);
        } catch (err) {
          if (!(err instanceof LlmUnavailableError) || attempt > 6) throw err;
          console.log(`    (429/no disponible, espero 30 s · intento ${attempt})`);
          await new Promise((r) => setTimeout(r, 30_000));
        }
      }
    },
  };
}

function report(results: RunResult[]): string {
  const modes: Mode[] = [...MODES];
  const lines = [
    '# Eval del Reviewer y de QA (specs 008 y 009)',
    '',
    `Generado ${new Date().toISOString()} · perfil ${PROFILE} · Developer ${results[0]?.model ?? '?'}` +
      ` · Reviewer ${results.find((r) => r.reviewerModel)?.reviewerModel ?? '—'}` +
      ` · QA ${results.find((r) => r.qaModel)?.qaModel ?? '—'} · una corrida por caso y modo.`,
    '',
    '| Caso | Sin ayuda | Con Reviewer | Con QA | Veredictos | QA por corrida | Tokens (sin / rev / qa) |',
    '|---|---|---|---|---|---|---|',
  ];
  const cases = [...new Set(results.map((r) => r.case))].sort();
  for (const c of cases) {
    const [off, rev, qa] = modes.map((m) => results.find((r) => r.case === c && r.mode === m));
    const cell = (r?: RunResult) =>
      !r ? '—' : r.error ? `💥 ${r.error.slice(0, 40)}` : `${r.hiddenPassed ? '✅' : '❌'} ${r.hiddenSummary}`;
    lines.push(
      `| ${c} | ${cell(off)} | ${cell(rev)} | ${cell(qa)} | ${rev?.verdicts.join(' → ') || '—'} | ` +
        `${qa?.qaRuns?.join(' → ') || '—'} | ${off?.tokens ?? '—'} / ${rev?.tokens ?? '—'} / ${qa?.tokens ?? '—'} |`,
    );
  }
  for (const m of modes) {
    const rs = results.filter((r) => r.mode === m && !r.error);
    const ok = rs.filter((r) => r.hiddenPassed).length;
    const tokens = rs.reduce((s, r) => s + r.tokens, 0);
    const secs = rs.reduce((s, r) => s + r.seconds, 0);
    lines.push('', `**${m}:** ${ok}/${rs.length} pasan los tests ocultos · ${tokens} tokens · ${secs} s`);
  }
  return lines.join('\n') + '\n';
}

async function main() {
  mkdirSync(RESULTS, { recursive: true });
  const only = process.argv.slice(2);
  const cases = readdirSync(CASES).filter((c) => only.length === 0 || only.includes(c)).sort();
  const repo = env('GITHUB_REPO');
  const ref = process.env.GITHUB_BASE_BRANCH ?? 'main';
  const snapshot = await new GitHubRestAdapter({ token: env('GITHUB_TOKEN') }).fetchSnapshot(repo, ref);
  console.log(`Repo ${repo}@${snapshot.sha.slice(0, 7)} · ${cases.length} caso(s)`);

  for (const c of cases) {
    // EVAL_MODES=sin-reviewer corre solo esa mitad (ej. sin cuota para el Reviewer).
    const modes = MODES.filter(
      (m) => !process.env.EVAL_MODES || process.env.EVAL_MODES.split(',').includes(m),
    );
    for (const mode of modes) {
      const file = join(RESULTS, `${c}.${mode}.json`);
      if (existsSync(file)) {
        const prev = JSON.parse(readFileSync(file, 'utf8')) as RunResult;
        if (!prev.error) {
          console.log(`  ${c} / ${mode}: ya corrido (${prev.hiddenPassed ? 'pasa' : 'no pasa'})`);
          continue;
        }
      }
      console.log(`  ${c} / ${mode}...`);
      const r = await runCase(c, mode, snapshot.archive, snapshot.sha, repo);
      writeFileSync(file, JSON.stringify(r, null, 2));
      console.log(
        `  → ${r.error ? `error: ${r.error}` : `${r.hiddenPassed ? 'PASA' : 'NO PASA'} ${r.hiddenSummary}`} · ${r.tokens} tokens · ${r.seconds} s`,
      );
    }
  }

  const all = readdirSync(RESULTS)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(RESULTS, f), 'utf8')) as RunResult);
  const md = report(all);
  writeFileSync(join(ROOT, PROFILE === 'groq' ? 'RESULTS.md' : `RESULTS-${PROFILE}.md`), md);
  console.log(`\n${md}`);
}

await main();
