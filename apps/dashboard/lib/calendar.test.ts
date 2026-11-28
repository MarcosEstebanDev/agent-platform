import test from 'node:test';
import assert from 'node:assert/strict';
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
} from './calendar.js';

const CBA = 'America/Argentina/Cordoba';

function entry(overrides: Partial<CalendarEntry>): CalendarEntry {
  return {
    id: 'T-1',
    title: 't',
    status: 'DONE',
    prNumber: null,
    prUrl: null,
    createdAt: '2026-11-27T13:00:00.000Z',
    closedAt: null,
    ...overrides,
  };
}

test('noviembre 2026 arranca en domingo: la grilla empieza el lunes 26 de octubre', () => {
  const grid = monthGrid('2026-11');
  assert.equal(grid[0]![0]!.key, '2026-10-26');
  assert.equal(grid[0]![0]!.inMonth, false);
  assert.equal(grid[0]![6]!.key, '2026-11-01');
  assert.equal(grid.at(-1)!.at(-1)!.key, '2026-12-06');
  assert.equal(grid.length, 6);
  assert.ok(grid.every((w) => w.length === 7));
});

test('un mes que empieza en lunes no arrastra dias del anterior', () => {
  // junio 2026 empieza en lunes.
  assert.equal(monthGrid('2026-06')[0]![0]!.key, '2026-06-01');
});

test('el dia es el de quien mira: las 22 h en Cordoba no son el dia siguiente', () => {
  // 2026-11-28 22:30 en Cordoba (UTC-3) = 2026-11-29 01:30 UTC.
  assert.equal(dayKey('2026-11-29T01:30:00.000Z', CBA), '2026-11-28');
  assert.equal(dayKey('2026-11-29T01:30:00.000Z', 'UTC'), '2026-11-29');
});

test('el rango pedido cubre toda la grilla con un dia de margen', () => {
  const range = gridRange(monthGrid('2026-11'));
  assert.equal(range.from, '2026-10-25T00:00:00.000Z');
  assert.equal(range.to, '2026-12-08T00:00:00.000Z');
});

test('cada modo agrupa por su fecha; "todo" pone el ticket en los dos dias', () => {
  const e = entry({ createdAt: '2026-11-27T13:00:00.000Z', closedAt: '2026-11-28T15:00:00.000Z' });

  assert.deepEqual([...groupByDay([e], 'created', CBA).keys()], ['2026-11-27']);
  assert.deepEqual([...groupByDay([e], 'closed', CBA).keys()], ['2026-11-28']);
  const all = groupByDay([e], 'all', CBA);
  assert.deepEqual([...all.keys()], ['2026-11-27', '2026-11-28']);
  assert.equal(all.get('2026-11-28')![0]!.kind, 'closed');
});

test('en "cerrados" un ticket abierto no aparece', () => {
  assert.equal(groupByDay([entry({ status: 'PR_OPEN', closedAt: null })], 'closed', CBA).size, 0);
});

test('los chips cuentan por estado y un ticket del mismo dia cuenta una vez', () => {
  const same = entry({ id: 'A', createdAt: '2026-11-28T12:00:00.000Z', closedAt: '2026-11-28T13:00:00.000Z' });
  const failed = entry({ id: 'B', status: 'FAILED', createdAt: '2026-11-28T12:00:00.000Z' });
  const open = entry({ id: 'C', status: 'CHECKS_RUNNING', createdAt: '2026-11-28T12:00:00.000Z' });

  const items = groupByDay([same, failed, open], 'all', CBA).get('2026-11-28')!;

  assert.deepEqual(countBuckets(items), { done: 1, failed: 1, active: 1 });
});

test('los estados de review o en curso son "en curso"', () => {
  assert.equal(bucketOf('CHANGES_REQUESTED'), 'active');
  assert.equal(bucketOf('DONE'), 'done');
  assert.equal(bucketOf('FAILED'), 'failed');
});

test('navegacion de meses y parametros invalidos', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(parseMonth('2026-13', '2026-11-28'), '2026-11');
  assert.equal(parseMonth('2026-08', '2026-11-28'), '2026-08');
  assert.equal(parseMode('cualquier cosa'), 'all');
  assert.match(monthLabel('2026-11'), /noviembre.*2026/);
});
