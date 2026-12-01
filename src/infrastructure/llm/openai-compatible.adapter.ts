import {
  LlmToolCallRejectedError,
  LlmUnavailableError,
  type LlmMessage,
  type LlmToolCall,
  type LlmPort,
  type LlmResponse,
  type LlmStopReason,
  type LlmToolDefinition,
} from '../../domain/ports/llm.port.js';

/**
 * Adapter para cualquier proveedor con API compatible con OpenAI.
 *
 * No está atado a ninguno: base URL, API key y modelo son configuración.
 * Probado contra Groq; sirve igual para OpenRouter, Cerebras, Mistral,
 * el endpoint OpenAI de Gemini, o un Ollama local.
 *
 * Esta generalización salió de que GitHub Models se retiró en julio 2026
 * mientras se estaba construyendo esto. Los proveedores gratis van y vienen;
 * la base URL tiene que ser un dato, no una constante.
 */

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id: string;
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export interface OpenAiCompatibleConfig {
  /** Sin barra final. Ej: https://api.groq.com/openai/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /**
   * Un 429 que pide esperar hasta esto se espera y se reintenta UNA vez antes
   * de rendirse (y de pasarle la posta al respaldo). Default 20 s: el limite
   * por minuto del free tier de Groq pide ~8 s, y caer a un modelo local por
   * 8 s de espera es cambiar calidad por nada. 0 lo apaga.
   */
  maxRetryWaitMs?: number;
  /** Para los tests: como se espera. */
  sleep?: (ms: number) => Promise<void>;
}

export class OpenAiCompatibleAdapter implements LlmPort {
  private readonly baseUrl: string;

  constructor(private readonly config: OpenAiCompatibleConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
  }

  get modelName(): string {
    return this.config.model;
  }

  async complete(input: {
    messages: LlmMessage[];
    tools: LlmToolDefinition[];
  }): Promise<LlmResponse> {
    const res = await this.post('/chat/completions', {
      model: this.config.model,
      messages: input.messages.map(toWireMessage),
      tools: input.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      })),
      tool_choice: 'auto',
    });

    const data = (await res.json()) as ChatCompletionResponse;
    const choice = data.choices?.[0];
    if (!choice) throw new Error('El proveedor devolvió una respuesta sin choices');

    const structured = (choice.message?.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      // `arguments` viene como string JSON. Si el modelo lo emite mal,
      // preferimos un objeto vacío antes que romper el loop entero.
      arguments: safeParseArgs(tc.function.arguments),
    }));
    const content = choice.message?.content ?? null;

    // Algunos modelos locales (qwen2.5-coder en Ollama) escriben el tool call
    // como texto en vez de usar tool_calls. Sin esto, el loop lo lee como
    // "termine" y la corrida cierra sin hacer nada (ADR 0017).
    const fromText =
      structured.length === 0
        ? parseTextToolCalls(content, new Set(input.tools.map((t) => t.name)))
        : [];

    return {
      text: fromText.length > 0 ? null : content,
      toolCalls: fromText.length > 0 ? fromText : structured,
      stopReason: fromText.length > 0 ? 'tool_calls' : mapStopReason(choice.finish_reason),
      usage: {
        input: data.usage?.prompt_tokens ?? 0,
        output: data.usage?.completion_tokens ?? 0,
      },
      model: this.modelName,
    };
  }

  /** Lista los modelos que la API key puede usar. Sirve para no adivinar IDs. */
  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${this.config.apiKey}` },
    });
    if (!res.ok) throw new Error(`GET /models → ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    return (data.data ?? []).map((m) => m.id).filter((id): id is string => !!id).sort();
  }

  private async post(path: string, body: unknown): Promise<Response> {
    const maxWait = this.config.maxRetryWaitMs ?? 20_000;
    const sleep = this.config.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}${path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.config.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
      } catch (err) {
        // Sin respuesta: proveedor caido o local apagado (Ollama sin levantar).
        throw new LlmUnavailableError(`${this.baseUrl} no responde: ${String(err)}`);
      }

      if (res.ok) return res;

      const text = await res.text();
      // Un 429 que dice cuanto esperar, si es poco, se espera una vez. Uno
      // que pide minutos (cuota diaria) sigue de largo al respaldo.
      if (res.status === 429 && attempt === 1) {
        const wait = retryAfterMs(res.headers.get('retry-after'), text);
        if (wait !== null && wait <= maxWait) {
          await sleep(wait + 250);
          continue;
        }
      }
      throw this.failure(res.status, text);
    }
  }

  private failure(status: number, text: string): Error {
    const rejected = toolCallRejection(status, text);
    if (rejected) return new LlmToolCallRejectedError(rejected);
    const hint = errorHint(status, this.config.model);
    const message = `${this.baseUrl} → ${status}${hint}\n${text}`;
    if (isUnavailable(status)) return new LlmUnavailableError(message, status);
    return new Error(message);
  }
}

/**
 * Codigos con que el proveedor dice "el MODELO genero algo invalido", no
 * "tu request esta mal":
 * - `tool_use_failed`: JSON roto o una tool que no esta en `tools`.
 * - `output_parse_failed`: escribio prosa donde iba un tool call (Groq con
 *   gpt-oss, verificacion del 2026-11-28).
 */
const MODEL_OUTPUT_CODES = new Set(['tool_use_failed', 'output_parse_failed']);

/** Cuanto de lo que genero el modelo se le devuelve para que se corrija. */
const MAX_FAILED_GENERATION_CHARS = 300;

/**
 * Si el 400 es por una salida mal generada por el modelo, el motivo; si no,
 * null. El motivo vuelve al modelo como error de tool (ADR 0015) y la corrida
 * sigue. Cualquier otro 400 (request mal armado por nosotros) sigue siendo un
 * error de verdad.
 */
export function toolCallRejection(status: number, body: string): string | null {
  if (status !== 400) return null;
  try {
    const json = JSON.parse(body) as {
      error?: { code?: string; message?: string; failed_generation?: string };
    };
    const code = json.error?.code;
    if (!code || !MODEL_OUTPUT_CODES.has(code)) return null;
    const message = json.error?.message ?? 'tool call invalido';
    if (code !== 'output_parse_failed') return message;
    // Sin lo que escribio, el modelo no sabe que corregir.
    const generated = (json.error?.failed_generation ?? '').trim();
    const clip =
      generated.length > MAX_FAILED_GENERATION_CHARS
        ? `${generated.slice(0, MAX_FAILED_GENERATION_CHARS)}…`
        : generated;
    return (
      'Tu respuesta no se pudo interpretar: para actuar llama a una tool, no lo describas en texto.' +
      (clip ? ` Escribiste: "${clip}"` : '')
    );
  } catch {
    return null;
  }
}

/**
 * Cuanto pide esperar un 429, en ms: el header `retry-after` (segundos) o el
 * "try again in 8.25s" del cuerpo de Groq. Null si no lo dice.
 */
export function retryAfterMs(header: string | null, body: string): number | null {
  if (header && /^\d+(\.\d+)?$/.test(header.trim())) return Math.ceil(Number(header) * 1000);
  const m = /try again in (?:(\d+)m)?(\d+(?:\.\d+)?)s/i.exec(body);
  if (!m) return null;
  return Math.ceil((Number(m[1] ?? 0) * 60 + Number(m[2])) * 1000);
}

/**
 * Tool calls escritos como texto: `{"name": "...", "arguments": {...}}`, un
 * array de esos, envueltos o no en un bloque ```json o en <tool_call>.
 *
 * Conservador a proposito: TODO el contenido tiene que ser eso, y cada nombre
 * tiene que ser una tool que se ofrecio. Un texto que solo menciona JSON, o
 * que nombra una tool inexistente, sigue siendo texto: mejor que el agente
 * "termine" a que ejecute algo que no pidio.
 */
export function parseTextToolCalls(content: string | null, tools: Set<string>): LlmToolCall[] {
  if (!content) return [];
  const strict = strictTextToolCalls(content, tools);
  return strict.length > 0 ? strict : embeddedToolCalls(content, tools);
}

/** Todo el contenido es el tool call (o una lista de ellos). */
function strictTextToolCalls(content: string, tools: Set<string>): LlmToolCall[] {
  const body = content
    .trim()
    .replace(/^<tool_call>\s*([\s\S]*?)\s*<\/tool_call>$/, '$1')
    .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, '$1')
    .trim();
  if (!body.startsWith('{') && !body.startsWith('[')) return [];

  let items: unknown[];
  try {
    const parsed: unknown = JSON.parse(body);
    items = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    // Varios objetos seguidos, uno por linea (asi los manda qwen2.5-coder
    // cuando quiere hacer mas de una cosa en el mismo turno).
    const values = splitJsonValues(body);
    if (!values) return [];
    items = values;
  }

  const calls: LlmToolCall[] = [];
  for (const [i, item] of items.entries()) {
    if (typeof item !== 'object' || item === null) return [];
    const { name, arguments: args } = item as { name?: unknown; arguments?: unknown };
    if (typeof name !== 'string' || !tools.has(name)) return [];
    const parsedArgs = typeof args === 'string' ? safeParseArgs(args) : args;
    if (typeof parsedArgs !== 'object' || parsedArgs === null || Array.isArray(parsedArgs)) return [];
    calls.push({ id: `text-call-${Date.now()}-${i}`, name, arguments: parsedArgs as Record<string, unknown> });
  }
  return calls;
}

/**
 * `{...}\n{...}` → los valores, o null si algo no es JSON valido. Recorre por
 * profundidad de llaves respetando strings: un `}` dentro del codigo que el
 * modelo quiere escribir no corta el objeto.
 */
function splitJsonValues(text: string): unknown[] | null {
  const values: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      if (depth === 0) return null;
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth < 0) return null;
      if (depth === 0) {
        try {
          values.push(JSON.parse(text.slice(start, i + 1)));
        } catch {
          return null;
        }
      }
    } else if (depth === 0 && !/\s/.test(ch)) {
      // Texto suelto entre objetos: no es una lista de tool calls.
      return null;
    }
  }
  return depth === 0 && values.length > 0 ? values : null;
}

/**
 * Tool calls metidos en medio de prosa: "Voy a crear el archivo... {"name":
 * "write_file", "arguments": {...}}". Asi responde qwen2.5-coder:7b, y con
 * el parser estricto el agente "terminaba" sin hacer nada (eval 2 de la
 * spec 008: 0/6, todos por formato).
 *
 * Sigue siendo conservador en lo que importa: cada objeto tiene que parsear
 * COMPLETO como JSON, nombrar una tool ofrecida y traer argumentos objeto.
 * Un bloque de codigo JS con llaves no parsea y se ignora; un JSON que nombra
 * una tool inexistente, tambien.
 */
function embeddedToolCalls(content: string, tools: Set<string>): LlmToolCall[] {
  const calls: LlmToolCall[] = [];
  for (const candidate of balancedObjects(content)) {
    let item: unknown;
    try {
      item = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const { name, arguments: args } = item as { name?: unknown; arguments?: unknown };
    // Tiene forma de tool call pero nombra algo que no se ofrecio: el modelo
    // esta confundido sobre que puede hacer. No se ejecuta nada del mensaje,
    // igual que en el camino estricto.
    if (typeof name === 'string' && args !== undefined && !tools.has(name)) return [];
    if (typeof name !== 'string' || !tools.has(name)) continue;
    const parsedArgs = typeof args === 'string' ? safeParseArgs(args) : args;
    if (typeof parsedArgs !== 'object' || parsedArgs === null || Array.isArray(parsedArgs)) continue;
    calls.push({
      id: `text-call-${Date.now()}-${calls.length}`,
      name,
      arguments: parsedArgs as Record<string, unknown>,
    });
  }
  return calls;
}

/**
 * Los `{...}` de primer nivel balanceados de un texto. Dentro de un objeto
 * respeta los strings (una llave entre comillas no cuenta); afuera es prosa
 * y las comillas no significan nada.
 */
function balancedObjects(text: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (depth > 0 && inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (depth > 0 && ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0) found.push(text.slice(start, i + 1));
    }
  }
  return found;
}

/** Transitorio: rate limit o el proveedor con problemas propios. */
export function isUnavailable(status: number): boolean {
  return status === 429 || status >= 500;
}

function errorHint(status: number, model: string): string {
  switch (status) {
    case 401:
    case 403:
      return ': API key inválida o sin permisos.';
    case 404:
      return `: el modelo "${model}" no existe en este proveedor. Corré "npm run models" para ver los disponibles.`;
    case 410:
      return ': el endpoint fue retirado. Hay que cambiar de proveedor.';
    case 429:
      return ': límite de rate del free tier alcanzado. Esperá o bajá la frecuencia.';
    default:
      return '';
  }
}

function toWireMessage(m: LlmMessage): Record<string, unknown> {
  if (m.role === 'tool') {
    return { role: 'tool', tool_call_id: m.toolCallId, content: m.content ?? '' };
  }
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return {
      role: 'assistant',
      content: m.content,
      tool_calls: m.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
      })),
    };
  }
  return { role: m.role, content: m.content ?? '' };
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function mapStopReason(reason: string | undefined): LlmStopReason {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'tool_calls':
      return 'tool_calls';
    case 'length':
      return 'length';
    default:
      return 'other';
  }
}
