/**
 * La logica de la vista de calendario. Pura, como narrate.ts: fechas,
 * grilla y agrupado se prueban sin Next, sin API y sin reloj.
 *
 * Un "dia" es un dia de calendario en la zona horaria de quien mira, no un
 * dia UTC: un ticket cerrado a las 22 h en Cordoba es de ese dia, aunque en
 * UTC ya sea el siguiente.
 */

import type { TicketStatus } from './api';

export type CalendarMode = 'created' | 'closed' | 'all';

export interface CalendarEntry {
  id: string;
  title: string;
  status: TicketStatus;
  prNumber: number | null;
  prUrl: string | null;
  createdAt: string;
  closedAt: string | null;
}

/** Que paso ese dia con el ticket. */
export interface DayItem {
  entry: CalendarEntry;
  kind: 'created' | 'closed';
}

export type Bucket = 'done' | 'failed' | 'active';

export interface GridDay {
  /** `YYYY-MM-DD`. */
  key: string;
  day: number;
  inMonth: boolean;
}

/** `YYYY-MM-DD` del instante en la zona dada. */
export function dayKey(iso: string | Date, timeZone: string): string {
  // en-CA formatea como YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

/** `YYYY-MM` valido o el mes de `today`. */
export function parseMonth(param: string | undefined, today: string): string {
  if (param && /^\d{4}-(0[1-9]|1[0-2])$/.test(param)) return param;
  return today.slice(0, 7);
}

export function parseMode(param: string | undefined): CalendarMode {
  return param === 'created' || param === 'closed' ? param : 'all';
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );
}

/**
 * Las semanas del mes, de lunes a domingo, con los dias de los meses vecinos
 * que completan la primera y la ultima. Aritmetica en UTC a proposito: son
 * fechas de calendario, no instantes, y asi el cambio de horario no corre
 * ningun dia.
 */
export function monthGrid(month: string): GridDay[][] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  // getUTCDay: 0 = domingo. Lunes primero.
  const lead = (first.getUTCDay() + 6) % 7;
  const start = new Date(Date.UTC(y, m - 1, 1 - lead));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const weeks = Math.ceil((lead + daysInMonth) / 7);

  const grid: GridDay[][] = [];
  for (let w = 0; w < weeks; w++) {
    const week: GridDay[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start.getTime() + (w * 7 + i) * 86_400_000);
      week.push({
        key: d.toISOString().slice(0, 10),
        day: d.getUTCDate(),
        inMonth: d.getUTCMonth() === m - 1,
      });
    }
    grid.push(week);
  }
  return grid;
}

/**
 * El rango a pedirle a la API para la grilla. Un dia de margen a cada lado:
 * la grilla son dias locales y la API habla en instantes; con el margen
 * entra cualquier zona horaria, y lo que sobra lo descarta `groupByDay`.
 */
export function gridRange(grid: GridDay[][]): { from: string; to: string } {
  const first = grid[0]![0]!.key;
  const last = grid.at(-1)!.at(-1)!.key;
  const from = new Date(`${first}T00:00:00Z`).getTime() - 86_400_000;
  const to = new Date(`${last}T00:00:00Z`).getTime() + 2 * 86_400_000;
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

/** Lo que pasa cada dia, segun el modo. En `all`, un ticket puede estar en dos dias. */
export function groupByDay(
  entries: readonly CalendarEntry[],
  mode: CalendarMode,
  timeZone: string,
): Map<string, DayItem[]> {
  const days = new Map<string, DayItem[]>();
  const add = (key: string, item: DayItem) => {
    const list = days.get(key) ?? [];
    list.push(item);
    days.set(key, list);
  };
  for (const entry of entries) {
    if (mode !== 'closed') add(dayKey(entry.createdAt, timeZone), { entry, kind: 'created' });
    if (mode !== 'created' && entry.closedAt) {
      add(dayKey(entry.closedAt, timeZone), { entry, kind: 'closed' });
    }
  }
  return days;
}

/** El color del chip. Todo lo que no termino es "en curso". */
export function bucketOf(status: TicketStatus): Bucket {
  if (status === 'DONE') return 'done';
  if (status === 'FAILED') return 'failed';
  return 'active';
}

/** Cuantos de cada color hay en un dia, para los chips de la celda. */
export function countBuckets(items: readonly DayItem[]): Record<Bucket, number> {
  const counts: Record<Bucket, number> = { done: 0, failed: 0, active: 0 };
  // Un ticket creado y cerrado el mismo dia cuenta una vez.
  const seen = new Set<string>();
  for (const { entry } of items) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    counts[bucketOf(entry.status)]++;
  }
  return counts;
}
