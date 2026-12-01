import test from 'node:test';
import assert from 'node:assert/strict';
import { epicVerdict, MAX_SUBTICKETS, parsePlan, readPlan, readyChildren, techLeadTask } from './epic.js';
import { canTransitionFor, type Ticket, type TicketStatus } from './ticket.js';

const sub = (key: string, dependsOn?: string) => ({ key, title: `t${key}`, task: `hacer ${key}`, ...(dependsOn ? { dependsOn } : {}) });

test('un plan válido se acepta, con dependencias hacia atrás', () => {
  const r = parsePlan({ summary: 'tres partes', subtickets: [sub('1'), sub('2'), sub('3', '1')] });
  assert.ok(r.ok);
  assert.equal(r.plan.subtickets.length, 3);
  assert.equal(r.plan.subtickets[2]!.dependsOn, '1');
});

test('un plan inválido NO se acepta: se multiplicaría por N', () => {
  assert.equal(parsePlan(null).ok, false);
  assert.equal(parsePlan({ subtickets: [] }).ok, false);
  assert.equal(parsePlan({ subtickets: Array.from({ length: MAX_SUBTICKETS + 1 }, (_, i) => sub(String(i))) }).ok, false);
  assert.equal(parsePlan({ subtickets: [sub('1'), sub('1')] }).ok, false, 'key repetida');
  assert.equal(parsePlan({ subtickets: [{ key: '1', title: '', task: 'x' }] }).ok, false, 'sin título');
  assert.equal(parsePlan({ subtickets: [{ key: '1', title: 'x', task: ' ' }] }).ok, false, 'sin tarea');
});

test('una dependencia hacia adelante o inexistente se rechaza: no puede haber ciclos', () => {
  const forward = parsePlan({ subtickets: [sub('1', '2'), sub('2')] });
  assert.equal(forward.ok, false);
  if (!forward.ok) assert.match(forward.reason, /no es un subticket anterior/);
  assert.equal(parsePlan({ subtickets: [sub('1', '1')] }).ok, false, 'depender de sí mismo');
  assert.equal(parsePlan({ subtickets: [sub('1', 'nada')] }).ok, false);
});

test('sin key, se numeran en orden', () => {
  const r = parsePlan({ subtickets: [{ title: 'a', task: 'x' }, { title: 'b', task: 'y', dependsOn: '1' }] });
  assert.ok(r.ok);
  assert.deepEqual(r.plan.subtickets.map((s) => s.key), ['1', '2']);
});

test('readPlan lee lo guardado y no explota con basura', () => {
  assert.equal(readPlan(JSON.stringify({ summary: 's', subtickets: [sub('1')] }))?.subtickets.length, 1);
  assert.equal(readPlan('{no es json'), null);
  assert.equal(readPlan(null), null);
});

const child = (id: string, status: TicketStatus, dependsOnId: string | null = null, branch: string | null = null) =>
  ({ id, title: id, status, dependsOnId, branch }) as Ticket;

test('arrancan los hijos sin dependencia, y los que dependen de uno en DONE, sobre su rama', () => {
  const ready = readyChildren([
    child('a', 'DONE', null, 'feature/TICKET-a'),
    child('b', 'BACKLOG', 'a'),
    child('c', 'BACKLOG'),
    child('d', 'BACKLOG', 'e'),
    child('e', 'PR_OPEN', null, 'feature/TICKET-e'),
    child('f', 'ASSIGNED'),
  ]);
  assert.deepEqual(
    ready.map((r) => [r.ticket.id, r.baseBranch]),
    [
      ['b', 'feature/TICKET-a'],
      ['c', null],
    ],
  );
});

test('el estado de la épica sale de los hijos', () => {
  assert.deepEqual(epicVerdict([child('a', 'DONE'), child('b', 'DONE')]), { status: 'DONE' });
  assert.deepEqual(epicVerdict([child('a', 'DONE'), child('b', 'PR_OPEN')]), { status: 'DELEGATED', done: 1, total: 2 });
  const failed = epicVerdict([child('a', 'DONE'), child('b', 'FAILED')]);
  assert.equal(failed.status, 'FAILED');
  assert.equal(epicVerdict([]).status, 'FAILED');
});

test('cada tipo de ticket tiene sus estados', () => {
  assert.equal(canTransitionFor('EPIC', 'IN_PROGRESS', 'PLANNED'), true);
  assert.equal(canTransitionFor('TASK', 'IN_PROGRESS', 'PLANNED'), false, 'un TASK no planifica');
  assert.equal(canTransitionFor('EPIC', 'IN_PROGRESS', 'PR_OPEN'), false, 'una épica no abre PR');
  assert.equal(canTransitionFor('EPIC', 'PLANNED', 'DELEGATED'), true);
  assert.equal(canTransitionFor('EPIC', 'DELEGATED', 'DONE'), true);
  assert.equal(canTransitionFor('EPIC', 'FAILED', 'DELEGATED'), true, 'reintentar un hijo la reabre');
  assert.equal(canTransitionFor('EPIC', 'DELEGATED', 'PR_OPEN'), false);
  assert.equal(canTransitionFor('TASK', 'IN_PROGRESS', 'PR_OPEN'), true);
});

test('la tarea del Tech Lead lleva la épica y los archivos', () => {
  const t = techLeadTask('Módulo de geometría', ['src/math.js']);
  assert.match(t, /Módulo de geometría/);
  assert.match(t, /- src\/math\.js/);
  assert.match(t, /submit_plan/);
});

test('una dependencia con el nombre mal escrito no se pierde en silencio', () => {
  // El caso real de la demo: qwen3.8-27b inventó el nombre del campo.
  const r = parsePlan({
    summary: 's',
    subtickets: [
      { key: '1', title: 'área', task: 'a' },
      { key: '2', title: 'perímetro', task: 'b', dependsOn_key_de_area: '1' },
      { key: '3', title: 'esCuadrado', task: 'c', dependsOn_key_de_perimetro: '2' },
    ],
  });
  assert.ok(r.ok);
  assert.deepEqual(r.plan.subtickets.map((s) => s.dependsOn), [undefined, '1', '2']);
});

test('dos dependencias distintas en un subticket invalidan el plan', () => {
  const r = parsePlan({ subtickets: [sub('1'), sub('2'), { key: '3', title: 'c', task: 'c', dependsOn: '1', dependsOnTambien: '2' }] });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /más de una dependencia/);
});

test('cada rechazo suma su motivo a los anteriores, con tope', async () => {
  const { rejectionFeedback } = await import('./epic.js');
  const first = rejectionFeedback(null, 'Cada parte en su archivo');
  const second = rejectionFeedback(first, 'Usá dependsOn');
  assert.match(second, /- Cada parte en su archivo\n- Usá dependsOn/);
  assert.match(second, /TODOS estos motivos/);

  let many: string | null = null;
  for (let i = 1; i <= 7; i++) many = rejectionFeedback(many, `motivo ${i}`);
  assert.doesNotMatch(many!, /motivo 2\b/);
  assert.match(many!, /motivo 3[\s\S]*motivo 7/);

  // Un feedback que no es de rechazos (por ejemplo, de CI) no se arrastra.
  assert.doesNotMatch(rejectionFeedback('CI falló: test X', 'nuevo'), /CI falló/);
});
