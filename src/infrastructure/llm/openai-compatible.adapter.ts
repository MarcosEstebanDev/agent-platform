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
    const rejected = toolCallRejection(res.status, text);
    if (rejected) throw new LlmToolCallRejectedError(rejected);
    const hint = errorHint(res.status, this.config.model);
    const message = `${this.baseUrl} → ${res.status}${hint}\n${text}`;
    if (isUnavailable(res.status)) throw new LlmUnavailableError(message, res.status);
    throw new Error(message);
  }
}

/**
 * Si el 400 es por un tool call mal generado, el motivo; si no, null.
 *
 * Groq (y otros que validan del lado del servidor) responden 400 con
 * `code: "tool_use_failed"` cuando el modelo emite JSON roto o llama a una
 * tool que no esta en `tools`. Cualquier otro 400 (request mal armado por
 * nosotros) sigue siendo un error de verdad.
 */
export function toolCallRejection(status: number, body: string): string | null {
  if (status !== 400) return null;
  try {
    const json = JSON.parse(body) as { error?: { code?: string; message?: string } };
    if (json.error?.code !== 'tool_use_failed') return null;
    return json.error.message ?? 'tool call invalido';
  } catch {
    return null;
  }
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
