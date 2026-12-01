import type { GatesConfig } from './application/evaluate-gates.use-case.js';
import type { AgentBudget } from './domain/agent-runner.js';
import type { ExportOptions } from './domain/ports/sandbox.port.js';
import type { LlmPort } from './domain/ports/llm.port.js';
import { FallbackLlmAdapter } from './infrastructure/llm/fallback.adapter.js';
import { OpenAiCompatibleAdapter } from './infrastructure/llm/openai-compatible.adapter.js';
import { DockerSandboxFactory } from './infrastructure/sandbox/docker-sandbox.factory.js';
import { instanceIdFor } from './infrastructure/sandbox/instance.js';

/**
 * Lectura de configuracion, en un solo lugar.
 *
 * La API y el worker son dos procesos distintos con dos composition roots
 * distintos, pero tienen que interpretar el mismo `.env` igual. Duplicar el
 * parseo es como se llega a que el worker use un modelo y la API reporte otro.
 */

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Falta ${name} en el entorno (.env)`);
  return value;
}

export function buildLlm(onFallback?: (reason: string) => void): LlmPort {
  const primary = new OpenAiCompatibleAdapter({
    baseUrl: requireEnv('LLM_BASE_URL'),
    apiKey: requireEnv('LLM_API_KEY'),
    model: process.env.LLM_MODEL ?? 'openai/gpt-oss-120b',
  });

  // Respaldos en cadena (ADR 0017): LLM_FALLBACK_* es el primero,
  // LLM_FALLBACK_2_*, LLM_FALLBACK_3_*... los siguientes. Cada nivel contesta
  // si el anterior no esta disponible. Sin ninguno, todo igual que antes.
  const chain = readFallbackChain();
  if (chain.length === 0) return primary;
  const cooldownMs = Number(process.env.LLM_FALLBACK_COOLDOWN_MS ?? 60_000);
  // Se arma desde el ultimo: Fallback(principal, Fallback(2do, 3ro)).
  const tail = chain.reduceRight<LlmPort | null>(
    (rest, next) => (rest ? new FallbackLlmAdapter(next, rest, { cooldownMs, onFallback }) : next),
    null,
  )!;
  return new FallbackLlmAdapter(primary, tail, { cooldownMs, onFallback });
}

/** Hasta 5 niveles de respaldo: LLM_FALLBACK_*, LLM_FALLBACK_2_*, ... */
function readFallbackChain(): LlmPort[] {
  const chain: LlmPort[] = [];
  for (const prefix of ['LLM_FALLBACK', 'LLM_FALLBACK_2', 'LLM_FALLBACK_3', 'LLM_FALLBACK_4', 'LLM_FALLBACK_5']) {
    const model = process.env[`${prefix}_MODEL`];
    if (!model) break;
    chain.push(
      new OpenAiCompatibleAdapter({
        baseUrl: process.env[`${prefix}_BASE_URL`] ?? 'http://localhost:11434/v1',
        // Ollama no valida la key, pero el header tiene que ir.
        apiKey: process.env[`${prefix}_API_KEY`] ?? 'ollama',
        model,
      }),
    );
  }
  return chain;
}

export function buildSandboxFactory(): DockerSandboxFactory {
  return new DockerSandboxFactory({
    image: process.env.SANDBOX_IMAGE,
    // Cualquier valor que no sea exactamente 'bridge' cae en 'none'. El
    // default inseguro nunca se activa por un typo.
    network: process.env.SANDBOX_NETWORK === 'bridge' ? 'bridge' : 'none',
    // Mismo criterio al reves: solo 'off' exacto apaga la instalacion (ADR 0020).
    install: process.env.SANDBOX_INSTALL === 'off' ? 'off' : 'lockfile',
    installTimeoutMs: readInt('SANDBOX_INSTALL_TIMEOUT_MS'),
    instance: sandboxInstance(),
  });
}

/** La instancia dueña de los sandboxes de este proceso (ADR 0029). */
export function sandboxInstance(): string {
  return instanceIdFor(process.env.DATABASE_URL, process.env.SANDBOX_INSTANCE);
}

/**
 * Techos de la extraccion del workspace.
 *
 * Mismo criterio que `readBudget`: solo las claves configuradas, para no
 * pisar los defaults del adapter con `undefined`.
 */
export function readExportOptions(): ExportOptions {
  const options: ExportOptions = {};

  const maxFileBytes = readInt('EXPORT_MAX_FILE_BYTES');
  if (maxFileBytes !== undefined) options.maxFileBytes = maxFileBytes;

  const maxTotalBytes = readInt('EXPORT_MAX_TOTAL_BYTES');
  if (maxTotalBytes !== undefined) options.maxTotalBytes = maxTotalBytes;

  const exclude = process.env.EXPORT_EXCLUDE;
  if (exclude?.trim()) {
    options.exclude = exclude.split(',').map((s) => s.trim()).filter(Boolean);
  }

  return options;
}

/**
 * Solo incluye las claves realmente configuradas.
 *
 * No es cosmetico: el runner hace `{ ...DEFAULT_BUDGET, ...budget }`, y una
 * clave presente con valor `undefined` PISA el default. Devolver
 * `{ maxTokens: undefined }` desactivaria el limite de tokens en silencio.
 */
export function readBudget(): Partial<AgentBudget> {
  const budget: Partial<AgentBudget> = {};

  const maxIterations = readInt('BUDGET_MAX_ITERATIONS');
  if (maxIterations !== undefined) budget.maxIterations = maxIterations;

  const maxWallClockMs = readInt('BUDGET_MAX_WALL_CLOCK_MS');
  if (maxWallClockMs !== undefined) budget.maxWallClockMs = maxWallClockMs;

  const maxTokens = readInt('BUDGET_MAX_TOKENS');
  if (maxTokens !== undefined) budget.maxTokens = maxTokens;

  return budget;
}

export function readInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} debe ser un numero positivo, no "${raw}"`);
  }
  return value;
}

// ─── GitHub: PRs (fase 2) y gates (fase 3) ──────────────────────────────────

export interface GitHubConfig {
  token: string;
  /** `owner/nombre` */
  repo: string;
  base: string;
  /** Sin secreto el webhook queda deshabilitado; el poller cubre igual. */
  webhookSecret?: string;
}

/**
 * null si no hay token: la API puede arrancar igual (sus rutas de GitHub
 * responden 503). El worker, en cambio, lo exige: sin GitHub no hay donde
 * entregar el trabajo, y correr al agente seria gastar tokens para nada.
 */
export function readGitHubConfig(): GitHubConfig | null {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token || token === 'PEGA_TU_PAT_ACA') return null;

  const repo = requireEnv('GITHUB_REPO').trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new Error(`GITHUB_REPO debe tener la forma owner/nombre, no "${repo}"`);
  }
  return {
    token,
    repo,
    base: process.env.GITHUB_BASE_BRANCH?.trim() || 'main',
    webhookSecret: process.env.GITHUB_WEBHOOK_SECRET?.trim() || undefined,
  };
}

/** Mismo criterio que `readBudget`: solo lo configurado, sin pisar defaults. */
export function readGatesConfig(repo: string): GatesConfig {
  const config: GatesConfig = { repo };

  const timeoutMs = readInt('GATES_TIMEOUT_MS');
  if (timeoutMs !== undefined) config.timeoutMs = timeoutMs;

  const maxAttempts = readInt('GATES_MAX_ATTEMPTS');
  if (maxAttempts !== undefined) config.maxAttempts = maxAttempts;

  const nonBlocking = process.env.GATES_NON_BLOCKING;
  if (nonBlocking?.trim()) {
    config.nonBlocking = nonBlocking.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return config;
}

/**
 * El Reviewer de la fase 4a (ADR 0022). Apagado salvo REVIEW_ENABLED=true:
 * duplica tokens, y se prende cuando el eval muestra que vale la pena.
 */
export function readReviewConfig(): { enabled: boolean; maxRounds: number; llm?: LlmPort } {
  // Sin REVIEW_LLM_MODEL, el Reviewer usa el mismo modelo que el Developer.
  const model = process.env.REVIEW_LLM_MODEL;
  return {
    enabled: process.env.REVIEW_ENABLED === 'true',
    maxRounds: readInt('REVIEW_MAX_ROUNDS') ?? 2,
    ...(model
      ? {
          llm: new OpenAiCompatibleAdapter({
            baseUrl: process.env.REVIEW_LLM_BASE_URL ?? requireEnv('LLM_BASE_URL'),
            apiKey: process.env.REVIEW_LLM_API_KEY ?? requireEnv('LLM_API_KEY'),
            model,
          }),
        }
      : {}),
  };
}

/** QA antes del Developer (ADR 0026). Mismo esquema que el Reviewer: QA_ENABLED, QA_MAX_ROUNDS, QA_LLM_*. */
export function readQaConfig(): { enabled: boolean; maxRounds: number; llm?: LlmPort } {
  const model = process.env.QA_LLM_MODEL;
  return {
    enabled: process.env.QA_ENABLED === 'true',
    maxRounds: readInt('QA_MAX_ROUNDS') ?? 2,
    ...(model
      ? {
          llm: new OpenAiCompatibleAdapter({
            baseUrl: process.env.QA_LLM_BASE_URL ?? requireEnv('LLM_BASE_URL'),
            apiKey: process.env.QA_LLM_API_KEY ?? requireEnv('LLM_API_KEY'),
            model,
          }),
        }
      : {}),
  };
}

/** Modelo propio del Tech Lead (backlog #6, ADR 0028). Sin TECH_LEAD_LLM_MODEL, el de siempre. */
export function readTechLeadLlm(): LlmPort | undefined {
  const model = process.env.TECH_LEAD_LLM_MODEL;
  if (!model) return undefined;
  return new OpenAiCompatibleAdapter({
    baseUrl: process.env.TECH_LEAD_LLM_BASE_URL ?? requireEnv('LLM_BASE_URL'),
    apiKey: process.env.TECH_LEAD_LLM_API_KEY ?? requireEnv('LLM_API_KEY'),
    model,
  });
}
