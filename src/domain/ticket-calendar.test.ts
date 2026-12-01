import test from 'node:test';
import assert from 'node:assert/strict';
import type { Ticket } from './ticket.js';
import { calendarEntries, closedAt, parseRange, MAX_RANGE_DAYS } from './ticket-calendar.js';

const d = (iso: string) => new Date(iso);

function ticket(overrides: Partial<Ticket>): Ticket {
  return {
    id: 'T-1',
    title: 't',
    task: 'x',
    status: 'BACKLOG',
    kind: 'TASK',
    parentId: null,
    dependsOnId: null,
    baseBranch: null,
    plan: null,
    createdById: null,
    branch: null,
    prNumber: null,
    prUrl: null,
    gateAttempts: 0,
    gateFeedback: null,
    checksStartedAt: null,
    statusReason: null,
    deliveredRunId: null,
    createdAt: d('2026-11-27T10:00:00Z'),
    updatedAt: d('2026-11-27T10:00:00Z'),
    ...overrides,
  };
}

const NOV = { from: d('2026-11-01T00:00:00Z'), to: d('2026-12-01T00:00:00Z') };

test('un ticket abierto no tiene fecha de cierre', () => {
  assert.equal(closedAt('PR_OPEN', [{ to: 'DONE', at: d('2026-11-20T00:00:00Z') }]), null);
});

test('el cierre es la ULTIMA entrada al estado actual: fallo, reintento, fallo', () => {
  const at = closedAt('FAILED', [
    { to: 'FAILED', at: d('2026-11-27T10:00:00Z') },
    { to: 'ASSIGNED', at: d('2026-11-27T11:00:00Z') },
    { to: 'FAILED', at: d('2026-11-28T09:00:00Z') },
  ]);
  assert.deepEqual(at, d('2026-11-28T09:00:00Z'));
});

test('un DONE despues de un FAILED se cierra el dia del DONE', () => {
  const at = closedAt('DONE', [
    { to: 'FAILED', at: d('2026-11-27T10:00:00Z') },
    { to: 'DONE', at: d('2026-11-28T12:00:00Z') },
  ]);
  assert.deepEqual(at, d('2026-11-28T12:00:00Z'));
});

test('entra lo creado o lo cerrado en el rango; lo de afuera no', () => {
  const entries = calendarEntries(
    [
      { ticket: ticket({ id: 'creado-en-nov' }), transitions: [] },
      {
        // Creado en octubre, cerrado en noviembre: aparece por el cierre.
        ticket: ticket({ id: 'cerrado-en-nov', status: 'DONE', createdAt: d('2026-10-30T10:00:00Z') }),
        transitions: [{ to: 'DONE', at: d('2026-11-02T10:00:00Z') }],
      },
      {
        ticket: ticket({ id: 'todo-en-oct', status: 'DONE', createdAt: d('2026-10-01T10:00:00Z') }),
        transitions: [{ to: 'DONE', at: d('2026-10-02T10:00:00Z') }],
      },
    ],
    NOV,
  );

  assert.deepEqual(entries.map((e) => e.id), ['cerrado-en-nov', 'creado-en-nov']);
  assert.deepEqual(entries[0]!.closedAt, d('2026-11-02T10:00:00Z'));
});

test('el cierre no sale de updatedAt: a un DONE se le siguen tocando campos', () => {
  const [entry] = calendarEntries(
    [
      {
        ticket: ticket({ status: 'DONE', updatedAt: d('2026-11-29T00:00:00Z') }),
        transitions: [{ to: 'DONE', at: d('2026-11-27T12:00:00Z') }],
      },
    ],
    NOV,
  );
  assert.deepEqual(entry!.closedAt, d('2026-11-27T12:00:00Z'));
});

test('el rango se valida: falta, invalido, invertido o demasiado largo', () => {
  assert.ok('error' in parseRange(undefined, '2026-11-01'));
  assert.ok('error' in parseRange('ayer', '2026-11-01'));
  assert.ok('error' in parseRange('2026-11-10', '2026-11-01'));
  assert.ok('error' in parseRange('2026-01-01', '2026-12-01'));
  const ok = parseRange('2026-10-27T00:00:00Z', '2026-12-08T00:00:00Z');
  assert.ok(!('error' in ok));
  assert.ok(MAX_RANGE_DAYS >= 42, 'una grilla de 6 semanas tiene que entrar');
});

test('un ticket cerrado antes de que existiera la historia usa updatedAt', () => {
  assert.deepEqual(closedAt('DONE', [], d('2026-11-28T02:22:00Z')), d('2026-11-28T02:22:00Z'));
  // Con historia, manda la historia aunque updatedAt sea posterior.
  assert.deepEqual(
    closedAt('DONE', [{ to: 'DONE', at: d('2026-11-27T12:00:00Z') }], d('2026-11-29T00:00:00Z')),
    d('2026-11-27T12:00:00Z'),
  );
  // Un abierto nunca tiene cierre, haya o no fallback.
  assert.equal(closedAt('PR_OPEN', [], d('2026-11-28T00:00:00Z')), null);
});
