import {
  LlmToolCallRejectedError,
  type LlmMessage,
  type LlmPort,
  type LlmResponse,
  type LlmToolDefinition,
} from './ports/llm.port.js';
import type { SandboxPort } from './ports/sandbox.port.js';
import type { QaFailure, QaTestFile } from './qa.js';
import type { ReviewComment, ReviewVerdict } from './review.js';
import { DEVELOPER, SEED_ORIGINAL, type AgentRole, type RoleName } from './roles.js';
import { workspaceRelative } from './workspace.js';

/**
 * El loop del agente. Dominio puro: sólo depende de los dos puertos.
 *
 * Emite eventos en vez de imprimir. Hoy los consume un console.log en run.ts;
 * en la fase 1 los va a consumir la máquina de estados del ticket sin que
 * este archivo cambie.
 */

export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; name: string; ok: boolean; preview: string }
  /** El proveedor rechazo un tool call mal generado; se le devolvio al modelo. */
  | { type: 'tool_call_rejected'; reason: string }
  /**
   * La barandilla freno un write_file sobre un archivo del repo que el agente
   * no leyo (spec 006). No es un error de la corrida: se le avisa al modelo.
   */
  | { type: 'write_blocked'; path: string }
  /**
   * El rol termino su turno sin llamar a su finishTool y se le pidio una vez
   * que la llame (ADR 0024). Sin esto, la revision en prosa se perdia.
   */
  | { type: 'finish_nudged'; tool: string }
  /**
   * El rol terminó su turno sin tool calls y sin decir nada, y se le pidió
   * una vez que siga (ADR 0030). gpt-oss-20b cortaba así sin haber hecho
   * cambios, y la corrida terminaba "completed" con el workspace intacto.
   */
  | { type: 'silence_nudged' }
  /**
   * El workspace se sembro con el repo antes de arrancar (spec 006). Lo emite
   * el caso de uso, como 'artifact': es el principio de la historia que el
   * rescate cierra.
   */
  | { type: 'workspace_seeded'; ref: string; files: number }
  /** Empieza un rol (ADR 0022): la consola y el PR separan dev de review. */
  | {
      type: 'phase';
      role: RoleName;
      round: number;
      /** Por qué vuelve el Developer: lo pidió el Reviewer o fallaron los tests de QA. */
      cause?: 'review' | 'qa';
    }
  /**
   * El plan del Tech Lead para una épica (ADR 0028): cuántos subtickets y
   * si es válido. El plan entero queda en el ticket, no acá.
   */
  | { type: 'plan'; ok: boolean; summary: string; subtickets: number; reason?: string }
  /** QA entregó sus tests de aceptación (ADR 0026). Sin el código: el Developer no los ve. */
  | {
      type: 'qa_tests';
      files: string[];
      summary: string;
      missing?: boolean;
      /**
       * El contenido, para reusarlo en el próximo intento del ticket en vez
       * de pagarle a QA otra vez (ADR 0027). Nunca llega al Developer ni al PR.
       */
      tests?: QaTestFile[];
      /** Son los tests de un intento anterior: QA no corrió esta vez. */
      reused?: boolean;
    }
  /** Resultado de los tests de QA sobre el trabajo del Developer en una ronda. */
  | {
      type: 'qa';
      round: number;
      total: number;
      passed: number;
      failed: number;
      failures: QaFailure[];
    }
  /** El veredicto del Reviewer en una ronda. */
  | {
      type: 'review';
      round: number;
      verdict: ReviewVerdict;
      summary: string;
      comments: ReviewComment[];
      missing?: boolean;
      fromProse?: boolean;
    }
  /** Dependencias del repo, instaladas con red antes del agente (ADR 0020). */
  | {
      type: 'dependencies_installed';
      status: 'installed' | 'skipped' | 'failed';
      durationMs: number;
      offline: boolean;
      detail?: string;
    }
  | {
      type: 'done';
      reason: AgentStopReason;
      /**
       * Qué rol terminó. Con fases, cada rol emite su 'done' y la corrida
       * sigue: sin esto, la consola decía "corrida terminada" en cada uno.
       */
      role?: RoleName;
      /** Cual de los tres presupuestos se agoto. Solo en 'budget_exceeded'. */
      budget?: ExceededBudget;
    }
  /**
   * Rescate del trabajo antes de destruir el sandbox.
   *
   * Lo emite el caso de uso, no el agente: el agente no sabe que su entorno
   * es efimero. Vive igual en la traza porque "que sobrevivio de esta
   * corrida" es parte de su historia, y es lo unico que explica un PR vacio.
   */
  | {
      type: 'artifact';
      files: number;
      /** Archivos sembrados que el agente borro. Falta en trazas viejas. */
      deleted?: number;
      bytes: number;
      truncated: boolean;
      /** Presente solo si la extraccion fallo. La corrida no se cae por esto. */
      error?: string;
    };

export type AgentStopReason = 'completed' | 'max_iterations' | 'budget_exceeded';

export type ExceededBudget = 'wall_clock' | 'tokens';

/**
 * Tres limites independientes: el que se agote primero corta la corrida.
 *
 * Son tres y no uno porque miden cosas distintas. Un agente enroscado en un
 * loop corto agota iteraciones; uno esperando un comando lento agota tiempo;
 * uno arrastrando un transcript gigante agota tokens. Cubrir solo uno deja
 * las otras dos formas de quemar plata abiertas.
 */
export interface AgentBudget {
  maxIterations: number;
  maxWallClockMs: number;
  maxTokens: number;
}

export const DEFAULT_BUDGET: AgentBudget = {
  maxIterations: 25,
  maxWallClockMs: 10 * 60_000,
  maxTokens: 100_000,
};

/** Lo que la corrida sabe del workspace antes de que el agente empiece. */
export interface AgentRunContext {
  /**
   * Archivos que ya estaban (la siembra del repo), relativos a /workspace.
   * Sobre estos, write_file exige haberlos leido antes.
   */
  seededFiles?: readonly string[];
  /** Qué rol corre. Default: el Developer de siempre. */
  role?: AgentRole;
}

/** Tokens por modelo: con respaldos y roles, una corrida usa varios (backlog #20). */
export type UsageByModel = Record<string, { input: number; output: number }>;

/** Suma el uso de `from` en `into` (roles de una misma corrida). Devuelve `into`. */
export function mergeUsage(into: UsageByModel, from: UsageByModel | undefined): UsageByModel {
  for (const [model, u] of Object.entries(from ?? {})) {
    const acc = (into[model] ??= { input: 0, output: 0 });
    acc.input += u.input;
    acc.output += u.output;
  }
  return into;
}

export interface AgentResult {
  reason: AgentStopReason;
  budget?: ExceededBudget;
  iterations: number;
  usage: { input: number; output: number };
  /** El mismo uso, separado por el modelo que contestó cada llamada. */
  usageByModel?: UsageByModel;
  transcript: LlmMessage[];
  /**
   * Los argumentos de la `finishTool` del rol, si la llamó (el veredicto
   * del Reviewer). Null si terminó sin llamarla.
   */
  output?: Record<string, unknown> | null;
}

/** El motivo del proveedor puede traer la generacion entera: se recorta. */
const MAX_REJECTION_CHARS = 500;

/** Techo de la salida de show_diff y run_tests: el resto es ruido caro. */
const MAX_TOOL_OUTPUT_CHARS = 8_000;

/**
 * Más alto que el de bash: el agente necesita archivos enteros para
 * reescribirlos, y cortar un archivo chico lo llevaría a perder contenido.
 */
const MAX_READ_FILE_CHARS = 40_000;

/** El aviso a un rol que terminó su turno sin decir ni hacer nada (ADR 0030). */
export const SILENCE_NUDGE =
  'Terminaste tu turno sin llamar a ninguna tool y sin escribir nada. Si la tarea está hecha, ' +
  'decí qué hiciste y cómo lo verificaste. Si no, seguí trabajando con tool calls.';

function rejectionFeedback(reason: string, tools: readonly LlmToolDefinition[]): string {
  const names = tools.map((t) => t.name).join(', ');
  return (
    `Tu ultimo tool call fue rechazado y no se ejecuto: ${reason}\n` +
    `Las unicas tools que existen son: ${names}. ` +
    'Los argumentos tienen que ser un objeto JSON valido. Reintenta.'
  );
}

export class AgentRunner {
  private readonly budget: AgentBudget;

  constructor(
    private readonly llm: LlmPort,
    private readonly sandbox: SandboxPort,
    budget: Partial<AgentBudget> = {},
    /** Inyectable para poder testear el corte por tiempo sin esperar 10 minutos. */
    private readonly now: () => number = Date.now,
  ) {
    this.budget = { ...DEFAULT_BUDGET, ...budget };
  }

  async run(
    task: string,
    onEvent: (event: AgentEvent) => void,
    context: AgentRunContext = {},
  ): Promise<AgentResult> {
    // Lo sembrado que el agente todavia no leyo. Leerlo o escribirlo lo saca:
    // despues de eso, el agente ya sabe que hay adentro.
    const unread = new Set(context.seededFiles ?? []);
    const role = context.role ?? DEVELOPER;
    const tools = role.tools;
    const messages: LlmMessage[] = [
      { role: 'system', content: role.systemPrompt },
      { role: 'user', content: task },
    ];
    const usage = { input: 0, output: 0 };
    const byModel: UsageByModel = {};
    const startedAt = this.now();
    let nudged = false;
    let silenceNudged = false;

    for (let i = 1; i <= this.budget.maxIterations; i++) {
      // El corte por tiempo se chequea ANTES de gastar otra llamada, no despues:
      // no tiene sentido pagar un request cuyo resultado ya no se va a usar.
      if (this.now() - startedAt >= this.budget.maxWallClockMs) {
        return this.cutByBudget('wall_clock', i - 1, usage, messages, onEvent, role.name, byModel);
      }

      let res: LlmResponse;
      try {
        res = await this.llm.complete({ messages, tools: [...tools] });
      } catch (err) {
        if (!(err instanceof LlmToolCallRejectedError)) throw err;
        // El modelo genero un tool call invalido y el proveedor lo rechazo
        // antes de devolverlo. No hay mensaje 'assistant' que agregar: se le
        // cuenta el error como un mensaje mas y se sigue. Consume la
        // iteracion, asi que un modelo que insiste no puede loopear gratis.
        const reason = err.reason.slice(0, MAX_REJECTION_CHARS);
        onEvent({ type: 'tool_call_rejected', reason });
        messages.push({ role: 'user', content: rejectionFeedback(reason, tools) });
        continue;
      }
      usage.input += res.usage.input;
      usage.output += res.usage.output;
      const who = res.model ?? this.llm.modelName;
      const acc = (byModel[who] ??= { input: 0, output: 0 });
      acc.input += res.usage.input;
      acc.output += res.usage.output;

      messages.push({
        role: 'assistant',
        content: res.text,
        toolCalls: res.toolCalls.length > 0 ? res.toolCalls : undefined,
      });

      if (res.text) onEvent({ type: 'text', text: res.text });

      // Sin tool calls, el agente terminó su turno.
      if (res.toolCalls.length === 0) {
        // Terminar mudo no es terminar: no hay ni un "listo" ni un "no
        // pude". UN aviso, con presupuesto (ADR 0030); si insiste, termina.
        // Solo para roles sin finishTool (el Developer): los que tienen una
        // ya reciben el aviso del ADR 0024, y dos avisos serían ruido.
        if (
          !role.finishTool &&
          !res.text?.trim() &&
          !silenceNudged &&
          i < this.budget.maxIterations &&
          usage.input + usage.output < this.budget.maxTokens
        ) {
          silenceNudged = true;
          onEvent({ type: 'silence_nudged' });
          messages.push({ role: 'user', content: SILENCE_NUDGE });
          continue;
        }

        // Algunos modelos escriben los argumentos de la finishTool como
        // texto JSON en vez de llamarla (gpt-oss, eval de la spec 008).
        // Si el turno termina con un objeto JSON, es la salida del rol.
        const output = role.finishTool ? jsonObjectIn(res.text) : undefined;

        // Un rol que tiene que entregar algo y no lo entrego recibe UN aviso
        // (ADR 0024): en el eval 2, gpt-oss escribia la revision en prosa y
        // sus objeciones se perdian. Solo si queda presupuesto: el aviso no
        // puede convertir un turno terminado en uno cortado.
        if (
          role.finishTool &&
          output === null &&
          !nudged &&
          i < this.budget.maxIterations &&
          usage.input + usage.output < this.budget.maxTokens
        ) {
          nudged = true;
          onEvent({ type: 'finish_nudged', tool: role.finishTool });
          messages.push({ role: 'user', content: finishNudge(role.finishTool) });
          continue;
        }

        onEvent({ type: 'done', reason: 'completed', role: role.name });
        return {
          reason: 'completed',
          iterations: i,
          usage,
          usageByModel: byModel,
          transcript: messages,
          ...(role.finishTool ? { output } : {}),
        };
      }

      // Se chequea despues del corte por 'completed': si el agente ya termino,
      // haber pasado el techo de tokens no convierte un exito en una falla.
      if (usage.input + usage.output >= this.budget.maxTokens) {
        return this.cutByBudget('tokens', i, usage, messages, onEvent, role.name, byModel);
      }

      // El protocolo exige una respuesta por CADA tool call. Si falta una,
      // el proveedor rechaza el request siguiente.
      for (const call of res.toolCalls) {
        onEvent({ type: 'tool_call', name: call.name, args: call.arguments });

        // La tool que entrega el resultado del rol cierra el turno: lo que
        // venga despues en la misma respuesta ya no importa.
        if (role.finishTool && call.name === role.finishTool) {
          onEvent({ type: 'done', reason: 'completed', role: role.name });
          return { reason: 'completed', iterations: i, usage, usageByModel: byModel, transcript: messages, output: call.arguments };
        }

        const output = await this.executeTool(role, call.name, call.arguments, unread, onEvent);

        onEvent({
          type: 'tool_result',
          name: call.name,
          ok: output.ok,
          preview: output.text.slice(0, 200),
        });

        messages.push({
          role: 'tool',
          toolCallId: call.id,
          content: output.text,
        });
      }
    }

    onEvent({ type: 'done', reason: 'max_iterations', role: role.name });
    return {
      reason: 'max_iterations',
      iterations: this.budget.maxIterations,
      usage,
      usageByModel: byModel,
      transcript: messages,
    };
  }

  /**
   * Cortar por presupuesto NO es un error del agente: es una decision del
   * orquestador. Por eso emite un 'done' con motivo, y no lanza.
   */
  private cutByBudget(
    budget: ExceededBudget,
    iterations: number,
    usage: { input: number; output: number },
    transcript: LlmMessage[],
    onEvent: (event: AgentEvent) => void,
    role: RoleName,
    usageByModel: UsageByModel = {},
  ): AgentResult {
    onEvent({ type: 'done', reason: 'budget_exceeded', budget, role });
    return { reason: 'budget_exceeded', budget, iterations, usage, usageByModel, transcript };
  }

  /**
   * Los errores de tool NO se propagan como excepción: se devuelven como texto
   * para que el modelo los lea y corrija el rumbo. Un throw acá mataría el loop
   * por un typo en un comando.
   */
  private async executeTool(
    role: AgentRole,
    name: string,
    args: Record<string, unknown>,
    unread: Set<string>,
    onEvent: (event: AgentEvent) => void,
  ): Promise<{ ok: boolean; text: string }> {
    // El proveedor ya rechaza una tool que no se ofrecio, pero un rol de
    // solo lectura no puede depender de que el proveedor valide.
    if (!role.tools.some((t) => t.name === name)) {
      return { ok: false, text: `Error: la tool "${name}" no esta disponible para el rol ${role.name}` };
    }
    try {
      switch (name) {
        case 'bash': {
          const r = await this.sandbox.exec(String(args.command ?? ''));
          const parts = [`exit code: ${r.exitCode}`];
          // Con techo (ADR 0030): un `ls -R` sobre node_modules metía todo en
          // el transcript y Groq respondía 413.
          if (r.stdout.trim()) parts.push(`stdout:\n${clipMiddle(r.stdout, MAX_TOOL_OUTPUT_CHARS)}`);
          if (r.stderr.trim()) parts.push(`stderr:\n${clipMiddle(r.stderr, MAX_TOOL_OUTPUT_CHARS)}`);
          return { ok: r.exitCode === 0, text: parts.join('\n') };
        }
        case 'write_file': {
          const path = String(args.path);
          if (role.writableRoot && !isUnder(path, role.writableRoot)) {
            return {
              ok: false,
              text: `Error: el rol ${role.name} solo puede escribir dentro de ${role.writableRoot}/`,
            };
          }
          const rel = workspaceRelative(path);
          // Barandilla, no frontera: con bash se puede escribir igual. Apunta
          // al error que se vio en la verificacion real, que fue reescribir
          // con write_file un package.json que el agente nunca miro.
          if (rel !== null && unread.has(rel)) {
            onEvent({ type: 'write_blocked', path: rel });
            return {
              ok: false,
              text:
                `Error: ${path} ya existe en el repo y no lo leiste. ` +
                'Leelo con read_file y despues escribilo completo, conservando lo que no cambia.',
            };
          }
          await this.sandbox.writeFile(path, String(args.content ?? ''));
          if (rel !== null) unread.delete(rel);
          return { ok: true, text: `Escrito: ${path}` };
        }
        case 'read_file': {
          const path = String(args.path);
          const content = await this.sandbox.readFile(path);
          const rel = workspaceRelative(path);
          if (rel !== null) unread.delete(rel);
          if (content.length > MAX_READ_FILE_CHARS) {
            return {
              ok: true,
              text:
                content.slice(0, MAX_READ_FILE_CHARS) +
                `
…
[Archivo cortado: tiene ${content.length} caracteres y se mostraron ${MAX_READ_FILE_CHARS}. ` +
                'No lo reescribas entero con write_file: perderías el resto. ' +
                'Leé las partes que necesites con bash (sed -n, head, tail) y editá solo eso.]',
            };
          }
          return { ok: true, text: content };
        }
        case 'show_diff': {
          const rel = workspaceRelative(String(args.path ?? ''));
          if (rel === null) return { ok: false, text: 'Error: la ruta tiene que estar dentro de /workspace' };
          const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
          // diff sale 1 cuando hay diferencias: es el caso normal, no un error.
          const r = await this.sandbox.exec(
            `diff -uN -- ${q(`${SEED_ORIGINAL}/${rel}`)} ${q(`/workspace/${rel}`)}`,
          );
          if (r.exitCode === 0) return { ok: true, text: `Sin cambios en ${rel}` };
          if (r.exitCode === 1) return { ok: true, text: clip(r.stdout) };
          return { ok: false, text: `Error: ${r.stderr.trim() || 'diff fallo'}` };
        }
        case 'run_tests': {
          const r = await this.sandbox.exec('npm test 2>&1');
          return { ok: r.exitCode === 0, text: `exit code: ${r.exitCode}\n${clip(r.stdout, true)}` };
        }
        default:
          return { ok: false, text: `Error: tool desconocida "${name}"` };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, text: `Error ejecutando ${name}: ${msg}` };
    }
  }
}

/**
 * Si `path` queda dentro de `root` una vez normalizado. Un `..` no sirve para
 * salir: QA no puede escribir codigo aunque lo intente (ADR 0026).
 */
export function isUnder(path: string, root: string): boolean {
  if (!path.startsWith('/')) return false;
  const parts: string[] = [];
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  const base = root.replace(/\/+$/, '');
  return `/${parts.join('/')}`.startsWith(`${base}/`);
}

/** El aviso a un rol que termino sin entregar su resultado (ADR 0024). */
export function finishNudge(tool: string): string {
  return (
    `Terminaste sin llamar a ${tool}, y sin esa llamada tu trabajo no llega a ningun lado. ` +
    `Llama a ${tool} ahora, con lo que ya concluiste. No escribas el resultado como texto.`
  );
}

/**
 * Recorta una salida larga dejando el principio y el final: en un comando, lo
 * que importa suele estar en las dos puntas (qué corrió y cómo terminó).
 */
export function clipMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}
… [${text.length - max} caracteres cortados] …
${text.slice(-half)}`;
}

/** Recorta una salida larga. La cola de un test es donde esta el error. */
function clip(text: string, keepTail = false): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  return keepTail
    ? `…${text.slice(-MAX_TOOL_OUTPUT_CHARS)}`
    : `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}…`;
}

/**
 * Un objeto JSON que es TODO el texto, con o sin bloque ```json. Null si no.
 * Conservador como parseTextToolCalls (ADR 0017): un texto que solo menciona
 * JSON no es una salida.
 */
export function jsonObjectIn(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  const body = text
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, '$1')
    .trim();
  if (!body.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
