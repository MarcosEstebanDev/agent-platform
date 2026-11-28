import { StatusBadge } from '@/components/badges';
import { ApiUnreachableError, listCalendar } from '@/lib/api';
import {
  bucketOf,
  countBuckets,
  dayKey,
  gridRange,
  groupByDay,
  monthGrid,
  monthLabel,
  parseMode,
  parseMonth,
  shiftMonth,
  type CalendarEntry,
  type CalendarMode,
  type DayItem,
} from '@/lib/calendar';

// Igual que el tablero: los workers cierran tickets sin que nadie navegue.
export const dynamic = 'force-dynamic';

/** La zona de quien mira. El dashboard corre local: la del server es la tuya. */
const TIME_ZONE = process.env.DASHBOARD_TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

const WEEKDAYS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];

const MODES: ReadonlyArray<{ mode: CalendarMode; label: string }> = [
  { mode: 'all', label: 'Todo' },
  { mode: 'created', label: 'Creados' },
  { mode: 'closed', label: 'Cerrados' },
];

type Search = Promise<{ month?: string; mode?: string; day?: string }>;

export default async function CalendarPage({ searchParams }: { searchParams: Search }) {
  const params = await searchParams;
  const today = dayKey(new Date(), TIME_ZONE);
  const month = parseMonth(params.month, today);
  const mode = parseMode(params.mode);
  const grid = monthGrid(month);

  let entries: CalendarEntry[] = [];
  let error: string | null = null;
  try {
    const range = gridRange(grid);
    entries = await listCalendar(range.from, range.to);
  } catch (err) {
    error =
      err instanceof ApiUnreachableError
        ? 'La API no responde. Levantala con "npm run api".'
        : err instanceof Error
          ? err.message
          : String(err);
  }

  const days = groupByDay(entries, mode, TIME_ZONE);
  const inMonth = new Set(grid.flat().filter((d) => d.inMonth).map((d) => d.key));
  const selected =
    params.day && /^\d{4}-\d{2}-\d{2}$/.test(params.day)
      ? params.day
      : inMonth.has(today)
        ? today
        : null;
  const totals = countBuckets([...days.entries()].filter(([k]) => inMonth.has(k)).flatMap(([, v]) => v));

  const href = (patch: { month?: string; mode?: CalendarMode; day?: string | null }) => {
    const q = new URLSearchParams();
    q.set('month', patch.month ?? month);
    q.set('mode', patch.mode ?? mode);
    const day = patch.day === undefined ? selected : patch.day;
    if (day) q.set('day', day);
    return `/calendar?${q}`;
  };

  return (
    <>
      <h1>Calendario</h1>
      <p className="muted" style={{ marginTop: 0, marginBottom: 20 }}>
        Qué se creó y qué se cerró cada día. Cerrado es DONE o FAILED, con la fecha en que
        llegó a ese estado.
      </p>

      {error ? <p className="error-box">{error}</p> : null}

      <div className="cal-toolbar">
        <div className="cal-nav">
          <a className="cal-btn" href={href({ month: shiftMonth(month, -1), day: null })} aria-label="Mes anterior">
            ◀
          </a>
          <span className="cal-month">{monthLabel(month)}</span>
          <a className="cal-btn" href={href({ month: shiftMonth(month, 1), day: null })} aria-label="Mes siguiente">
            ▶
          </a>
          <a className="cal-btn" href={href({ month: today.slice(0, 7), day: today })}>
            Hoy
          </a>
        </div>
        <div className="cal-modes" role="tablist">
          {MODES.map(({ mode: m, label }) => (
            <a key={m} className="cal-mode" aria-selected={m === mode} href={href({ mode: m })}>
              {label}
            </a>
          ))}
        </div>
        <div className="cal-totals">
          <Chip bucket="done" n={totals.done} label="DONE" />
          <Chip bucket="failed" n={totals.failed} label="FAILED" />
          <Chip bucket="active" n={totals.active} label="en curso" />
        </div>
      </div>

      <div className="cal-grid">
        {WEEKDAYS.map((w) => (
          <div className="cal-weekday" key={w}>
            {w}
          </div>
        ))}
        {grid.flat().map((d) => {
          const items = days.get(d.key) ?? [];
          const counts = countBuckets(items);
          return (
            <a
              key={d.key}
              href={href({ day: d.key })}
              className="cal-day"
              data-out={!d.inMonth || undefined}
              data-today={d.key === today || undefined}
              data-selected={d.key === selected || undefined}
              aria-label={`${d.key}: ${items.length} evento(s)`}
            >
              <span className="cal-num">{d.day}</span>
              <span className="cal-chips">
                <Chip bucket="done" n={counts.done} />
                <Chip bucket="failed" n={counts.failed} />
                <Chip bucket="active" n={counts.active} />
              </span>
            </a>
          );
        })}
      </div>

      {selected ? <DayPanel day={selected} items={days.get(selected) ?? []} /> : null}
    </>
  );
}

function Chip({ bucket, n, label }: { bucket: 'done' | 'failed' | 'active'; n: number; label?: string }) {
  if (n === 0 && !label) return null;
  return (
    <span className="cal-chip" data-bucket={bucket}>
      {n}
      {label ? ` ${label}` : ''}
    </span>
  );
}

function DayPanel({ day, items }: { day: string; items: DayItem[] }) {
  const title = new Intl.DateTimeFormat('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`));
  const time = (iso: string) =>
    new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TIME_ZONE }).format(
      new Date(iso),
    );

  return (
    <>
      <h2>{title}</h2>
      {items.length === 0 ? (
        <div className="panel muted">Nada ese día.</div>
      ) : (
        <div className="cal-list">
          {items.map(({ entry, kind }) => (
            <a
              key={`${entry.id}-${kind}`}
              className="cal-item"
              data-bucket={bucketOf(entry.status)}
              href={`/tickets/${entry.id}`}
            >
              <span className="cal-item-when">
                {kind === 'created' ? 'creado' : 'cerrado'} {time(kind === 'created' ? entry.createdAt : entry.closedAt!)}
              </span>
              <span className="cal-item-title">{entry.title}</span>
              <span className="cal-item-meta">
                {entry.prNumber ? `PR #${entry.prNumber} · ` : ''}
                {entry.id.slice(0, 8)}
              </span>
              <StatusBadge status={entry.status} />
            </a>
          ))}
        </div>
      )}
    </>
  );
}
