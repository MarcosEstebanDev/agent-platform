import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeTicketRepository } from './fakes.js';
import { TicketCalendarUseCase } from './ticket-calendar.use-case.js';

test('el cierre sale de la historia que escribe el repositorio', async () => {
  let now = Date.parse('2026-11-27T10:00:00Z');
  const tickets = new FakeTicketRepository(() => now);
  const t = await tickets.create({ title: 'calc', task: 'sumar' });
  for (const [from, to] of [
    ['BACKLOG', 'ASSIGNED'],
    ['ASSIGNED', 'IN_PROGRESS'],
  ] as const) {
    await tickets.transition(t.id, from, to);
  }
  now = Date.parse('2026-11-28T15:30:00Z');
  await tickets.transition(t.id, 'IN_PROGRESS', 'FAILED');

  const entries = await new TicketCalendarUseCase(tickets).execute({
    from: new Date('2026-11-01T00:00:00Z'),
    to: new Date('2026-12-01T00:00:00Z'),
  });

  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.status, 'FAILED');
  assert.deepEqual(entries[0]!.createdAt, new Date('2026-11-27T10:00:00Z'));
  assert.deepEqual(entries[0]!.closedAt, new Date('2026-11-28T15:30:00Z'));
});

test('un rango sin actividad devuelve vacio', async () => {
  const tickets = new FakeTicketRepository(() => Date.parse('2026-11-27T10:00:00Z'));
  await tickets.create({ title: 'x', task: 'y' });

  const entries = await new TicketCalendarUseCase(tickets).execute({
    from: new Date('2026-10-01T00:00:00Z'),
    to: new Date('2026-11-01T00:00:00Z'),
  });

  assert.deepEqual(entries, []);
});
