import test from 'node:test';
import assert from 'node:assert/strict';
import type { LlmResponse } from '../domain/ports/llm.port.js';
import { EnqueueTicketUseCase } from './enqueue-ticket.use-case.js';
import { ApproveEpicPlanUseCase, ReconcileEpicUseCase, RejectEpicPlanUseCase } from './epic.use-case.js';
import {
  deliveryFor,
  FakeLlm,
  FakeQueue,
  FakeSandboxFactory,
  FakeTicketRepository,
  FakeVcs,
} from './fakes.js';
import { RunTicketUseCase } from './run-ticket.use-case.js';

/** Fase 4c (ADR 0028): el Tech Lead planifica, una persona aprueba, los hijos trabajan. */

const PLAN = {
  summary: 'tres partes',
  subtickets: [
    { key: '1', title: 'Área', task: 'Creá src/area.js' },
    { key: '2', title: 'Perímetro', task: 'Creá src/perimetro.js' },
    { key: '3', title: 'Validaciones', task: 'Usá area.js para validar', dependsOn: '1' },
  ],
};

function submitPlan(args: Record<string, unknown> = PLAN): LlmResponse {
  return {
    text: null,
    toolCalls: [{ id: 'plan', name: 'submit_plan', arguments: args }],
    stopReason: 'tool_calls',
    usage: { input: 40, output: 20 },
  };
}

function build() {
  const tickets = new FakeTicketRepository();
  const queue = new FakeQueue();
  const enqueue = new EnqueueTicketUseCase(tickets, queue);
  const reconcile = new ReconcileEpicUseCase(tickets, enqueue);
  return {
    tickets,
    queue,
    enqueue,
    reconcile,
    approve: new ApproveEpicPlanUseCase(tickets, reconcile),
    reject: new RejectEpicPlanUseCase(tickets, enqueue),
  };
}

async function plannedEpic(tickets: FakeTicketRepository) {
  const epic = await tickets.create({ title: 'Geometría', task: 'Módulo de geometría', kind: 'EPIC' });
  tickets.patch(epic.id, { status: 'PLANNED', plan: JSON.stringify(PLAN) });
  return epic.id;
}

// ─── El Tech Lead en la corrida ─────────────────────────────────────────────

test('una épica corre al Tech Lead y queda PLANNED con el plan, sin PR', async () => {
  const tickets = new FakeTicketRepository();
  const vcs = new FakeVcs();
  const llm = new FakeLlm([submitPlan()]);
  const useCase = new RunTicketUseCase(tickets, llm, new FakeSandboxFactory(), deliveryFor(tickets, vcs));
  const epic = await tickets.create({ title: 'Geometría', task: 'Módulo de geometría', kind: 'EPIC' });

  const result = await useCase.execute(epic.id);

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'PLANNED');
  assert.equal(vcs.pullRequests.length, 0, 'una épica no abre PR');
  assert.equal(JSON.parse(result.ticket.plan!).subtickets.length, 3);
  const types = tickets.events.map((e) => e.event.type);
  assert.ok(types.includes('plan'));
  const phase = tickets.events.map((e) => e.event).find((e) => e.type === 'phase');
  assert.ok(phase && phase.type === 'phase' && phase.role === 'tech_lead');
});

test('un plan inválido deja la épica en FAILED con el motivo', async () => {
  const tickets = new FakeTicketRepository();
  const llm = new FakeLlm([submitPlan({ summary: 'x', subtickets: [{ key: '1', title: 'a', task: 'b', dependsOn: '9' }] })]);
  const useCase = new RunTicketUseCase(tickets, llm, new FakeSandboxFactory(), deliveryFor(tickets));
  const epic = await tickets.create({ title: 'E', task: 'x', kind: 'EPIC' });

  const result = await useCase.execute(epic.id);

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'FAILED');
  assert.match(result.ticket.statusReason ?? '', /no es un subticket anterior/);
});

// ─── Aprobar y rechazar ─────────────────────────────────────────────────────

test('aprobar crea los hijos y encola solo los que no dependen de nadie', async () => {
  const { tickets, queue, approve } = build();
  const epicId = await plannedEpic(tickets);

  const r = await approve.execute(epicId);

  assert.ok(r.ok);
  assert.equal(r.epic.status, 'DELEGATED');
  assert.equal(r.children.length, 3);
  const [area, perimetro, validaciones] = r.children;
  assert.equal(validaciones!.dependsOnId, area!.id);
  assert.ok(r.children.every((c) => c.parentId === epicId));
  assert.deepEqual(queue.enqueued.sort(), [area!.id, perimetro!.id].sort(), 'el 3 espera al 1');
  assert.equal(validaciones!.status, 'BACKLOG');
});

test('aprobar dos veces no crea los hijos dos veces', async () => {
  const { tickets, approve } = build();
  const epicId = await plannedEpic(tickets);

  await approve.execute(epicId);
  const again = await approve.execute(epicId);

  assert.equal(again.ok, false);
  assert.equal((await tickets.listChildren(epicId)).length, 3);
});

test('rechazar vuelve a planificar, con el motivo como feedback para el Tech Lead', async () => {
  const { tickets, queue, reject } = build();
  const epicId = await plannedEpic(tickets);

  const r = await reject.execute(epicId, 'Juntá área y perímetro en un solo ticket');

  assert.ok(r.ok);
  const epic = await tickets.findById(epicId);
  assert.equal(epic?.status, 'ASSIGNED');
  assert.match(epic?.gateFeedback ?? '', /Juntá área y perímetro/);
  assert.deepEqual(queue.enqueued, [epicId]);
  assert.equal((await tickets.listChildren(epicId)).length, 0);
});

// ─── Reconciliar ────────────────────────────────────────────────────────────

test('cuando el hijo del que depende otro llega a DONE, arranca el otro sobre su rama', async () => {
  const { tickets, queue, approve, reconcile } = build();
  const epicId = await plannedEpic(tickets);
  const { children } = (await approve.execute(epicId)) as { children: Array<{ id: string }> };
  const [area, , validaciones] = children;

  tickets.patch(area!.id, { status: 'DONE', branch: 'feature/TICKET-area' });
  await reconcile.afterChildChanged(area!.id);

  assert.ok(queue.enqueued.includes(validaciones!.id));
  const v = await tickets.findById(validaciones!.id);
  assert.equal(v?.baseBranch, 'feature/TICKET-area', 'PR encadenado sobre la rama de su dependencia');
  assert.equal(v?.status, 'ASSIGNED');
});

test('la épica llega a DONE cuando todos sus hijos lo están', async () => {
  const { tickets, approve, reconcile } = build();
  const epicId = await plannedEpic(tickets);
  const { children } = (await approve.execute(epicId)) as { children: Array<{ id: string }> };

  for (const c of children) tickets.patch(c.id, { status: 'DONE', branch: `feature/${c.id}` });
  await reconcile.execute(epicId);

  assert.equal((await tickets.findById(epicId))?.status, 'DONE');
});

test('un hijo FAILED falla la épica; reintentarlo la devuelve a DELEGATED', async () => {
  const { tickets, approve, reconcile, enqueue } = build();
  const epicId = await plannedEpic(tickets);
  const { children } = (await approve.execute(epicId)) as { children: Array<{ id: string }> };
  const perimetro = children[1]!;

  tickets.patch(perimetro.id, { status: 'FAILED' });
  await reconcile.execute(epicId);
  const failed = await tickets.findById(epicId);
  assert.equal(failed?.status, 'FAILED');
  assert.match(failed?.statusReason ?? '', /Perímetro/);

  // Reintentar la épica no replanifica: hay que reintentar el hijo.
  const retryEpic = await enqueue.execute(epicId);
  assert.equal(retryEpic.ok, false);

  await enqueue.execute(perimetro.id);
  await reconcile.execute(epicId);
  assert.equal((await tickets.findById(epicId))?.status, 'DELEGATED');
});

test('el barrido solo toca épicas', async () => {
  const { tickets, reconcile } = build();
  tickets.seed('FAILED', 'SUELTO');
  await reconcile.sweep();
  assert.equal((await tickets.findById('SUELTO'))?.status, 'FAILED');
});

test('con un modelo propio, el Tech Lead usa ese y no el del Developer', async () => {
  const tickets = new FakeTicketRepository();
  const developer = new FakeLlm([]);
  const techLead = new FakeLlm([submitPlan()]);
  const useCase = new RunTicketUseCase(
    tickets,
    developer,
    new FakeSandboxFactory(),
    deliveryFor(tickets),
    {},
    undefined,
    {},
    undefined,
    undefined,
    techLead,
  );
  const epic = await tickets.create({ title: 'E', task: 'x', kind: 'EPIC' });

  const result = await useCase.execute(epic.id);

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'PLANNED');
  assert.equal(techLead.calls, 1);
  assert.equal(developer.calls, 0);
});

test('rechazar dos veces le pasa al Tech Lead los dos motivos', async () => {
  const { tickets, reject } = build();
  const epicId = await plannedEpic(tickets);

  await reject.execute(epicId, 'Cada parte en su archivo');
  tickets.patch(epicId, { status: 'PLANNED' });
  await reject.execute(epicId, 'Usá dependsOn');

  const feedback = (await tickets.findById(epicId))?.gateFeedback ?? '';
  assert.match(feedback, /Cada parte en su archivo/);
  assert.match(feedback, /Usá dependsOn/);
});

test('una persona edita el plan: se valida igual, y aprobar usa el editado', async () => {
  const { tickets, approve } = build();
  const epicId = await plannedEpic(tickets);
  const { EditEpicPlanUseCase } = await import('./epic.use-case.js');
  const edit = new EditEpicPlanUseCase(tickets);

  // Un ciclo o una dependencia hacia adelante no pasan, venga de quien venga.
  const bad = await edit.execute(epicId, { summary: 'x', subtickets: [{ key: '1', title: 'a', task: 'a', dependsOn: '2' }, { key: '2', title: 'b', task: 'b' }] });
  assert.equal(bad.ok, false);

  // El caso de la demo: el modelo no puso el dependsOn y la persona lo agrega.
  const fixed = { ...PLAN, subtickets: PLAN.subtickets.map((s) => (s.key === '2' ? { ...s, dependsOn: '1' } : s)) };
  const ok = await edit.execute(epicId, fixed);
  assert.ok(ok.ok);
  assert.equal(ok.epic.statusReason, 'plan_edited');

  const approved = await approve.execute(epicId);
  assert.ok(approved.ok);
  const [area, perimetro] = approved.children;
  assert.equal(perimetro!.dependsOnId, area!.id);
});

test('la historia registra quién aprobó, editó o rechazó el plan (ADR 0033)', async () => {
  const { tickets, approve, reject } = build();
  const { EditEpicPlanUseCase } = await import('./epic.use-case.js');
  const epicId = await plannedEpic(tickets);

  await new EditEpicPlanUseCase(tickets).execute(epicId, PLAN, 'Lea');
  await reject.execute(epicId, 'Juntá dos', 'Lea');
  tickets.patch(epicId, { status: 'PLANNED' });
  await approve.execute(epicId, 'Lea');

  const decisions = tickets.history
    .filter((h) => h.ticketId === epicId && h.type === 'plan_decided')
    .map((h) => h.payload as { decision: string; by: string })
    .map((p) => `${p.decision}:${p.by}`);
  assert.deepEqual(decisions, ['edited:Lea', 'rejected:Lea', 'approved:Lea']);
});
