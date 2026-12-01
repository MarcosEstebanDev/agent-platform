import type { TicketDelivery, TicketStatus } from './ticket.js';

/**
 * La historia del ticket: que le paso, no que hizo el agente adentro.
 *
 * La traza de `agent_events` cuenta cada corrida por dentro (comandos,
 * archivos, respuestas). Pero lo que pasa ENTRE corridas -el PR que se abre,
 * CI que rechaza, el reintento, el FAILED- solo quedaba como el estado ACTUAL
 * del ticket: cada cambio pisaba al anterior. Esta historia es append-only,
 * igual que la traza (ADR 0006), y la escribe el repositorio en la misma
 * transaccion que el cambio (ADR 0016).
 */
export type TicketHistoryEvent =
  /** `by`: quién lo creó (ADR 0033). Falta en tickets de antes del login. */
  | { type: 'created'; title: string; by?: string }
  /** Una persona decidió sobre el plan de una épica (ADR 0033): la auditoría del alcance. */
  | { type: 'plan_decided'; decision: 'approved' | 'rejected' | 'edited'; by: string; feedback?: string }
  | { type: 'status_changed'; from: TicketStatus; to: TicketStatus }
  | { type: 'delivery'; changes: Partial<DeliveryChanges> };

/** `checksStartedAt` viaja como ISO: la historia es JSON. */
export type DeliveryChanges = Omit<TicketDelivery, 'checksStartedAt'> & {
  checksStartedAt: string | null;
};

/** El feedback de CI puede ser largo; a la historia va recortado. */
const MAX_FEEDBACK_CHARS = 1_000;

export function deliveryEvent(patch: Partial<TicketDelivery>): TicketHistoryEvent | null {
  const changes: Partial<DeliveryChanges> = {};
  for (const [key, value] of Object.entries(patch) as Array<[keyof TicketDelivery, unknown]>) {
    if (value === undefined) continue;
    if (key === 'checksStartedAt') {
      changes.checksStartedAt = value instanceof Date ? value.toISOString() : null;
    } else if (key === 'gateFeedback' && typeof value === 'string') {
      changes.gateFeedback = value.slice(0, MAX_FEEDBACK_CHARS);
    } else {
      (changes as Record<string, unknown>)[key] = value;
    }
  }
  return Object.keys(changes).length > 0 ? { type: 'delivery', changes } : null;
}
