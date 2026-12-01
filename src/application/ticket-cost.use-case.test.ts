import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PRICES } from '../domain/pricing.js';
import { FakeTicketRepository } from './fakes.js';
import { TicketCostUseCase } from './ticket-cost.use-case.js';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

async function runWith(tickets: FakeTicketRepository, ticketId: string, byModel: Record<string, { input: number; output: number }> | null) {
  const run = await tickets.startRun({ ticketId, model: 'openai/gpt-oss-120b (respaldo: qwen2.5-coder:7b)' });
  const input = Object.values(byModel ?? { x: { input: 1_000_000, output: 0 } }).reduce((s, u) => s + u.input, 0);
  await tickets.finishRun(run.id, {
    outcome: 'completed',
    iterations: 1,
    inputTokens: input,
    outputTokens: 0,
    ...(byModel ? { usageByModel: byModel } : {}),
  });
  return run.id;
}

test('el costo de un ticket suma sus corridas, cada una con su desglose', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('DONE', 'T-1');
  await runWith(tickets, 'T-1', { 'openai/gpt-oss-120b': { input: 1_000_000, output: 0 } });
  await runWith(tickets, 'T-1', { 'qwen2.5-coder:7b': { input: 5_000_000, output: 0 } });

  const cost = await new TicketCostUseCase(tickets, DEFAULT_PRICES).ofTicket('T-1');

  assert.ok(cost);
  close(cost.usd, 0.33);
  assert.equal(cost.runs.length, 2);
  assert.equal(cost.estimated, false);
});

test('una épica suma el plan y todos sus hijos', async () => {
  const tickets = new FakeTicketRepository();
  const epic = await tickets.create({ title: 'E', task: 'x', kind: 'EPIC' });
  const a = await tickets.create({ title: 'A', task: 'a', parentId: epic.id });
  const b = await tickets.create({ title: 'B', task: 'b', parentId: epic.id });
  await runWith(tickets, epic.id, { 'openai/gpt-oss-20b': { input: 1_000_000, output: 0 } });
  await runWith(tickets, a.id, { 'openai/gpt-oss-20b': { input: 2_000_000, output: 0 } });
  await runWith(tickets, b.id, null);

  const cost = await new TicketCostUseCase(tickets, DEFAULT_PRICES).ofTicket(epic.id);

  assert.ok(cost);
  close(cost.usd, 0.17 + 0.34 + 0.33);
  assert.deepEqual(cost.children.map((c) => c.title), ['A', 'B']);
  assert.equal(cost.estimated, true, 'el hijo B no tiene desglose');
});

test('el costo del mes junta las corridas del mes, con los tickets más caros primero', async () => {
  const tickets = new FakeTicketRepository(() => Date.parse('2026-12-01T12:00:00Z'));
  tickets.seed('DONE', 'BARATO');
  tickets.seed('DONE', 'CARO');
  await runWith(tickets, 'BARATO', { 'openai/gpt-oss-20b': { input: 1_000_000, output: 0 } });
  await runWith(tickets, 'CARO', { 'openai/gpt-oss-120b': { input: 3_000_000, output: 0 } });
  const useCase = new TicketCostUseCase(tickets, DEFAULT_PRICES);

  const dec = await useCase.ofMonth('2026-12');
  assert.ok(dec);
  close(dec.usd, 0.17 + 0.99);
  assert.deepEqual(dec.tickets.map((t) => t.ticketId), ['CARO', 'BARATO']);

  assert.equal((await useCase.ofMonth('2026-11'))?.usd, 0);
  assert.equal(await useCase.ofMonth('diciembre'), null);
  assert.equal(await useCase.ofMonth('2026-13'), null);
});

test('un ticket que no existe da null', async () => {
  assert.equal(await new TicketCostUseCase(new FakeTicketRepository(), DEFAULT_PRICES).ofTicket('nada'), null);
});
