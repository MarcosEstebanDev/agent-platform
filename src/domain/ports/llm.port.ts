/**
 * Puerto de LLM. El dominio no sabe qué proveedor hay del otro lado.
 *
 * Cambiar de GitHub Models a Gemini, a Anthropic o a un modelo local
 * es escribir otro adapter, no tocar el loop del agente.
 */

export interface LlmToolCall {
  /** ID que asigna el proveedor. Hay que devolverlo con el resultado. */
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  /** Sólo en mensajes 'assistant'. */
  toolCalls?: LlmToolCall[];
  /** Sólo en mensajes 'tool'. Referencia al LlmToolCall.id que responde. */
  toolCallId?: string;
}

export interface LlmToolDefinition {
  name: string;
  description: string;
  /** JSON Schema de los parámetros. */
  parameters: Record<string, unknown>;
}

export type LlmStopReason = 'stop' | 'tool_calls' | 'length' | 'other';

export interface LlmResponse {
  text: string | null;
  toolCalls: LlmToolCall[];
  stopReason: LlmStopReason;
  usage: { input: number; output: number };
  /**
   * Qué modelo contestó de verdad. Con respaldos (ADR 0017) puede no ser el
   * principal, y el costo depende de cuál fue (backlog #20). Sin esto, se
   * toma el modelName del puerto.
   */
  model?: string;
}

/**
 * El proveedor rechazo el tool call que genero el modelo: JSON mal formado,
 * una tool que no existe, argumentos que no validan contra el schema.
 *
 * No es una falla del proveedor ni de la red: es el modelo equivocandose,
 * igual que cuando corre un comando que da exit 1. Por eso el loop no lo
 * trata como fatal: se lo devuelve al modelo para que corrija (ADR 0015).
 */
export class LlmToolCallRejectedError extends Error {
  constructor(
    /** El motivo que dio el proveedor. Se le muestra al modelo. */
    readonly reason: string,
  ) {
    super(`El proveedor rechazo el tool call: ${reason}`);
    this.name = 'LlmToolCallRejectedError';
  }
}

/**
 * El proveedor no puede atender ahora: rate limit (429), caida (5xx) o red.
 *
 * Es transitorio y no tiene nada que ver con lo que pidio el modelo: es lo
 * que habilita caer a otro proveedor (ADR 0017). Una key invalida o un modelo
 * inexistente NO son esto: reintentar en otro lado no los arregla.
 */
export class LlmUnavailableError extends Error {
  constructor(
    message: string,
    /** Codigo HTTP, o undefined si ni siquiera hubo respuesta. */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}

export interface LlmPort {
  /** Nombre legible del modelo, para logs y trazas. */
  readonly modelName: string;

  complete(input: {
    messages: LlmMessage[];
    tools: LlmToolDefinition[];
  }): Promise<LlmResponse>;
}
