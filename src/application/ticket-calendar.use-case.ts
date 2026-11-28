import { calendarEntries, type CalendarEntry, type DateRange } from '../domain/ticket-calendar.js';
import type { TicketRepositoryPort } from '../domain/ports/ticket-repository.port.js';

/**
 * Los tickets creados o cerrados en un rango, para la vista de calendario.
 *
 * El repositorio trae los candidatos (todo lo que tuvo actividad en el rango)
 * con sus transiciones, y el dominio decide qué es "cerrado" y qué cae
 * adentro. Así la regla se prueba sin base.
 */
export class TicketCalendarUseCase {
  constructor(private readonly tickets: TicketRepositoryPort) {}

  async execute(range: DateRange): Promise<CalendarEntry[]> {
    const rows = await this.tickets.listActiveBetween(range);
    return calendarEntries(rows, range);
  }
}
