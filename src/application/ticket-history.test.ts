import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deliveryFor,
  FakeLlm,
  FakeSandboxFactory,
  FakeTicketRepository,
  FakeVcs,
  textResponse,
  toolResponse,
} from './fakes.js';
import { RunTicketUseCase } from './run-ticket.use-case.js';

/**
 * El contrato de historia (ADR 0016) visto desde los casos de uso: lo que
 * hacen queda contado sin que ninguno escriba la historia a mano.
 */

test('crear un ticket deja el primer evento de su historia', async () => {
  const tickets = new FakeTicketRepository();

  const ticket = await tickets.create({ title: 'Sumar', task: 'crea sum.js' });

  const history = await tickets.listTicketEvents(ticket.id);
  assert.deepEqual(
    history.map((e) => [e.type, e.payload]),
    [['created', { title: 'Sumar' }]],
  );
});

test('una corrida completa queda contada: estados en orden y el PR abierto', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  const vcs = new FakeVcs();
  const useCase = new RunTicketUseCase(
    tickets,
    new FakeLlm([toolResponse('echo'), textResponse('listo')]),
    new FakeSandboxFactory(),
    deliveryFor(tickets, vcs),
  );

  await useCase.execute('T-1');

  const history = await tickets.listTicketEvents('T-1');
  const states = history
    .filter((e) => e.type === 'status_changed')
    .map((e) => (e.payload as { to: string }).to);
  assert.deepEqual(states, ['ASSIGNED', 'IN_PROGRESS', 'PR_OPEN']);

  const pr = history.find(
    (e) => e.type === 'delivery' && (e.payload as { changes: { prNumber?: number } }).changes.prNumber,
  );
  assert.ok(pr, 'la apertura del PR tiene que quedar en la historia');
  // Los ids son crecientes: sirven de cursor para la consola.
  assert.deepEqual(
    history.map((e) => e.id),
    [...history.map((e) => e.id)].sort((a, b) => a - b),
  );
});

test('un compare-and-set perdido no deja historia: no hubo cambio', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('IN_PROGRESS');

  const result = await tickets.transition('T-1', 'BACKLOG', 'ASSIGNED');

  assert.equal(result, null);
  assert.deepEqual(await tickets.listTicketEvents('T-1'), []);
});

test('la historia se pagina por id, con after exclusivo', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  await tickets.transition('T-1', 'BACKLOG', 'ASSIGNED');
  await tickets.updateDelivery('T-1', { statusReason: 'x' });
  const [first] = await tickets.listTicketEvents('T-1');

  const rest = await tickets.listTicketEvents('T-1', { after: first!.id });

  assert.equal(rest.length, 1);
  assert.equal(rest[0]!.type, 'delivery');
});

test('cada ticket ve solo su historia', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG', 'T-1');
  tickets.seed('BACKLOG', 'T-2');
  await tickets.transition('T-2', 'BACKLOG', 'ASSIGNED');

  assert.deepEqual(await tickets.listTicketEvents('T-1'), []);
  assert.equal((await tickets.listTicketEvents('T-2')).length, 1);
});
