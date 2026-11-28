import {
  LlmUnavailableError,
  type LlmMessage,
  type LlmPort,
  type LlmResponse,
  type LlmToolDefinition,
} from '../../domain/ports/llm.port.js';

/**
 * Dos LLMs detras del mismo puerto: si el principal no esta disponible
 * (429, 5xx, sin red), contesta el de respaldo (ADR 0017).
 *
 * Pensado para Groq + Ollama: el principal es rapido y bueno pero tiene un
 * techo de tokens por minuto; el respaldo es local, sin limites, y mas lento.
 * El loop del agente no se entera: sigue hablando con un LlmPort.
 *
 * Despues de una falla, el principal queda en pausa `cooldownMs`. Sin eso,
 * cada iteracion volveria a pegarle a un proveedor que acaba de decir 429,
 * sumando latencia y, en algunos, alargando el castigo.
 */
export class FallbackLlmAdapter implements LlmPort {
  private pausedUntil = 0;

  constructor(
    private readonly primary: LlmPort,
    private readonly fallback: LlmPort,
    private readonly options: {
      cooldownMs?: number;
      /** Para dejar constancia en el log del worker. */
      onFallback?: (reason: string) => void;
      now?: () => number;
    } = {},
  ) {}

  get modelName(): string {
    return `${this.primary.modelName} (respaldo: ${this.fallback.modelName})`;
  }

  async complete(input: {
    messages: LlmMessage[];
    tools: LlmToolDefinition[];
  }): Promise<LlmResponse> {
    const now = this.options.now ?? Date.now;
    if (now() >= this.pausedUntil) {
      try {
        return await this.primary.complete(input);
      } catch (err) {
        // Solo lo transitorio. Una key invalida o un tool call rechazado no
        // se arreglan en otro proveedor, y taparlos esconderia el problema.
        if (!(err instanceof LlmUnavailableError)) throw err;
        this.pausedUntil = now() + (this.options.cooldownMs ?? 60_000);
        this.options.onFallback?.(
          `${this.primary.modelName} no disponible${err.status ? ` (${err.status})` : ''}: ` +
            `sigue ${this.fallback.modelName}`,
        );
      }
    }
    return this.fallback.complete(input);
  }
}
