import type { Ticket, TicketStatus } from './ticket.js';

/**
 * El calendario de tickets: cuándo se creó cada uno y cuándo se cerró.
 *
 * Dominio puro. "Cerrado" sale de la historia (ADR 0016) y no de `updatedAt`:
 * a un ticket DONE se le siguen actualizando campos (el número de PR, el
 * motivo), y su `updatedAt` deja de ser el día en que terminó.
 */

/** Estados de cierre. Desde FAILED se puede reintentar, pero hasta entonces está cerrado. */
export const CLOSING_STATUSES: readonly TicketStatus[] = ['DONE', 'FAILED'];

/** Más que esto no lo pide una vista de mes, y sí le cuesta a la base. */
export const MAX_RANGE_DAYS = 62;

export interface StatusTransition {
  to: TicketStatus;
  at: Date;
}

export interface CalendarEntry {
  id: string;
  title: string;
  status: TicketStatus;
  prNumber: number | null;
  prUrl: string | null;
  createdAt: Date;
  /** La última transición al estado de cierre actual. Null si sigue abierto. */
  closedAt: Date | null;
}

export interface DateRange {
  from: Date;
  /** Exclusivo. */
  to: Date;
}

/**
 * Cuándo se cerró, si está cerrado. Es la ÚLTIMA vez que entró a su estado
 * actual: un ticket que falló, se reintentó y falló de nuevo se cerró la
 * segunda vez, no la primera.
 */
export function closedAt(
  status: TicketStatus,
  transitions: readonly StatusTransition[],
  /**
   * Para tickets cerrados ANTES de que existiera la historia (ADR 0016): no
   * tienen ninguna transicion registrada, y su `updatedAt` es la mejor
   * aproximacion que queda. Sin esto, desaparecen de "cerrados".
   */
  fallback?: Date,
): Date | null {
  if (!CLOSING_STATUSES.includes(status)) return null;
  let last: Date | null = null;
  for (const t of transitions) {
    if (t.to === status && (last === null || t.at > last)) last = t.at;
  }
  return last ?? fallback ?? null;
}

function within(date: Date | null, range: DateRange): boolean {
  return date !== null && date >= range.from && date < range.to;
}

/** Lo que el calendario muestra del rango: lo creado o lo cerrado en él. */
export function calendarEntries(
  rows: ReadonlyArray<{ ticket: Ticket; transitions: readonly StatusTransition[] }>,
  range: DateRange,
): CalendarEntry[] {
  return rows
    .map(({ ticket, transitions }) => ({
      id: ticket.id,
      title: ticket.title,
      status: ticket.status,
      prNumber: ticket.prNumber,
      prUrl: ticket.prUrl,
      createdAt: ticket.createdAt,
      closedAt: closedAt(ticket.status, transitions, ticket.updatedAt),
    }))
    .filter((e) => within(e.createdAt, range) || within(e.closedAt, range))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * Valida el rango que llega por query string. Devuelve el motivo en vez de
 * lanzar: el controller decide el código HTTP.
 */
export function parseRange(from: unknown, to: unknown): DateRange | { error: string } {
  if (typeof from !== 'string' || typeof to !== 'string') {
    return { error: 'Se requieren "from" y "to" (ISO 8601)' };
  }
  const range = { from: new Date(from), to: new Date(to) };
  if (Number.isNaN(range.from.getTime()) || Number.isNaN(range.to.getTime())) {
    return { error: '"from" y "to" tienen que ser fechas ISO 8601' };
  }
  if (range.to <= range.from) return { error: '"to" tiene que ser posterior a "from"' };
  const days = (range.to.getTime() - range.from.getTime()) / 86_400_000;
  if (days > MAX_RANGE_DAYS) return { error: `El rango no puede pasar de ${MAX_RANGE_DAYS} días` };
  return range;
}
