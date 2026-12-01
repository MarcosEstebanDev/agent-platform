import test from 'node:test';
import assert from 'node:assert/strict';
import { narrateHistory, narrateRun, narrateRunEvent, sortLines, type RunInfo } from './narrate.js';

const AT = '2026-11-27T12:00:00.000Z';
const RUN: RunInfo = {
  id: 'r1',
  startedAt: AT,
  finishedAt: null,
  outcome: null,
  iterations: 0,
  error: null,
};

test('volver a ASSIGNED desde CHANGES_REQUESTED se cuenta como reintento', () => {
  const [line] = narrateHistory({
    id: 1,
    type: 'status_changed',
    payload: { from: 'CHANGES_REQUESTED', to: 'ASSIGNED' },
    at: AT,
  });
  assert.match(line!.text, /Reintento/);
});

test('la apertura del PR trae el link', () => {
  const lines = narrateHistory({
    id: 2,
    type: 'delivery',
    payload: { changes: { prNumber: 4, prUrl: 'https://github.com/x/pull/4', branch: 'feature/T' } },
    at: AT,
  });
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.href, 'https://github.com/x/pull/4');
  assert.match(lines[0]!.text, /PR #4/);
});

test('los motivos se traducen a criollo', () => {
  const [line] = narrateHistory({
    id: 3,
    type: 'delivery',
    payload: { changes: { statusReason: 'gates_exhausted' } },
    at: AT,
  });
  assert.match(line!.text, /3 veces/);
});

test('un bash del agente se narra con el comando', () => {
  const [line] = narrateRunEvent(RUN, 1, {
    seq: 0,
    type: 'tool_call',
    payload: { name: 'bash', args: { command: 'node --test' } },
    at: AT,
  });
  assert.equal(line!.text, 'Ejecuta: node --test');
});

test('un write_file exitoso no agrega ruido; uno fallido si', () => {
  const ok = narrateRunEvent(RUN, 1, {
    seq: 1,
    type: 'tool_result',
    payload: { name: 'write_file', ok: true, preview: 'Escrito' },
    at: AT,
  });
  const fail = narrateRunEvent(RUN, 1, {
    seq: 2,
    type: 'tool_result',
    payload: { name: 'write_file', ok: false, preview: 'EACCES' },
    at: AT,
  });
  assert.equal(ok.length, 0);
  assert.equal(fail[0]!.tone, 'fail');
});

test('una corrida con error se cuenta al cerrar, aunque la traza no tenga done', () => {
  const lines = narrateRun({ ...RUN, finishedAt: AT, outcome: 'error', error: 'Groq 400' }, 2);
  assert.equal(lines.length, 2);
  assert.match(lines[1]!.text, /Corrida 2 falló: Groq 400/);
});

test('el orden es por hora y, empatando, por llegada', () => {
  const a = narrateHistory({ id: 1, type: 'created', payload: { title: 'a' }, at: AT });
  const b = narrateRun(RUN, 1);
  const earlier = narrateHistory({ id: 0, type: 'created', payload: { title: 'z' }, at: '2026-11-27T11:00:00.000Z' });
  const sorted = sortLines([...a, ...b, ...earlier]);
  assert.deepEqual(sorted.map((l) => l.key), ['h-0', 'h-1', 'run-r1-start']);
});

test('un run_error no se repite como motivo: ya lo cuenta el cierre de la corrida', () => {
  const lines = narrateHistory({
    id: 9,
    type: 'delivery',
    payload: { changes: { statusReason: 'run_error: Groq 429' } },
    at: AT,
  });
  assert.equal(lines.length, 0);
});

test('volver a ASSIGNED desde FAILED es un reintento manual', () => {
  const [line] = narrateHistory({
    id: 10,
    type: 'status_changed',
    payload: { from: 'FAILED', to: 'ASSIGNED' },
    at: AT,
  });
  assert.match(line!.text, /Reintento manual/);
});

test('el rescate cuenta los borrados; las trazas viejas sin el campo no cambian', () => {
  const [withDeleted] = narrateRunEvent(RUN, 1, {
    seq: 9,
    type: 'artifact',
    payload: { files: 2, bytes: 40, truncated: false, deleted: 1 },
    at: AT,
  });
  assert.match(withDeleted!.text, /Rescata 2 archivo\(s\) \(40 B\) y 1 borrado\(s\)/);

  const [old] = narrateRunEvent(RUN, 1, {
    seq: 9,
    type: 'artifact',
    payload: { files: 2, bytes: 40, truncated: false },
    at: AT,
  });
  assert.doesNotMatch(old!.text, /borrado/);
});

test('la instalacion de dependencias se narra; saltearla no hace ruido', () => {
  const ev = (payload: Record<string, unknown>) =>
    narrateRunEvent(RUN, 1, { seq: 1, type: 'dependencies_installed', payload, at: AT });

  const [ok] = ev({ status: 'installed', durationMs: 4200, offline: true });
  assert.equal(ok!.text, 'Instala dependencias con npm ci (4.2 s); el agente trabaja sin red');

  const [bad] = ev({ status: 'failed', durationMs: 900, offline: true, detail: 'ERESOLVE' });
  assert.equal(bad!.tone, 'warn');
  assert.match(bad!.text, /ERESOLVE/);

  assert.deepEqual(ev({ status: 'skipped', durationMs: 1, offline: true }), []);
});

test('las fases y el veredicto del Reviewer se narran, con cada comentario', () => {
  const ev = (type: 'phase' | 'review', payload: Record<string, unknown>) =>
    narrateRunEvent(RUN, 1, { seq: 1, type, payload, at: AT });

  assert.match(ev('phase', { role: 'reviewer', round: 1 })[0]!.text, /Reviewer revisa el cambio \(ronda 1\)/);
  assert.match(ev('phase', { role: 'developer', round: 2 })[0]!.text, /corrige lo que pidió el Reviewer/);

  const lines = ev('review', {
    round: 1,
    verdict: 'request_changes',
    summary: 'Falta el cero',
    comments: [{ path: 'src/math.js', comment: 'divide(1, 0) tiene que lanzar' }],
  });
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.tone, 'warn');
  assert.match(lines[1]!.text, /src\/math\.js: divide\(1, 0\)/);
  assert.notEqual(lines[0]!.key, lines[1]!.key, 'las keys de React no se pisan');

  assert.equal(ev('review', { round: 1, verdict: 'approve', summary: 'ok', comments: [] })[0]!.tone, 'ok');

  const prose = ev('review', {
    round: 1,
    verdict: 'request_changes',
    summary: 'x',
    comments: [{ comment: 'No se eliminan acentos' }],
    fromProse: true,
  });
  assert.match(prose[0]!.text, /no llamó a submit_review/);
  assert.match(prose[1]!.text, /acentos/);
});

test('el aviso por la tool de cierre se narra', () => {
  const [line] = narrateRunEvent(RUN, 1, { seq: 1, type: 'finish_nudged', payload: { tool: 'submit_review' }, at: AT });
  assert.match(line!.text, /sin llamar a submit_review/);
  assert.equal(line!.tone, 'warn');
});

test('QA se narra: sus tests ocultos, cada corrida y por qué vuelve el Developer', () => {
  const ev = (type: 'phase' | 'qa_tests' | 'qa', payload: Record<string, unknown>) =>
    narrateRunEvent(RUN, 1, { seq: 1, type, payload, at: AT });

  assert.match(ev('phase', { role: 'qa', round: 1 })[0]!.text, /QA escribe tests de aceptación/);
  assert.match(ev('phase', { role: 'developer', round: 2, cause: 'qa' })[0]!.text, /tests de QA que fallaron/);
  assert.match(ev('phase', { role: 'developer', round: 2 })[0]!.text, /lo que pidió el Reviewer/, 'trazas viejas sin cause');

  assert.match(ev('qa_tests', { files: ['.qa-acceptance/a.test.mjs'], summary: 'cubre NaN' })[0]!.text, /1 archivo de tests, ocultos/);
  assert.equal(ev('qa_tests', { files: [], summary: '', missing: true })[0]!.tone, 'warn');

  assert.equal(ev('qa', { round: 1, total: 3, passed: 3, failed: 0, failures: [] })[0]!.tone, 'ok');
  const failed = ev('qa', { round: 1, total: 3, passed: 2, failed: 1, failures: [{ name: 'NaN', detail: 'devolvió 0' }] });
  assert.equal(failed.length, 2);
  assert.match(failed[0]!.text, /2\/3/);
  assert.match(failed[1]!.text, /NaN: devolvió 0/);
  assert.notEqual(failed[0]!.key, failed[1]!.key);
});

test('el fin del turno de cada rol no se narra como el fin de la corrida', () => {
  const done = (payload: Record<string, unknown>) =>
    narrateRunEvent(RUN, 1, { seq: 1, type: 'done', payload, at: AT })[0]!;

  assert.match(done({ reason: 'completed', role: 'qa' }).text, /^QA terminó de escribir sus tests/);
  assert.match(done({ reason: 'completed', role: 'reviewer' }).text, /Reviewer terminó la revisión/);
  assert.match(done({ reason: 'completed', role: 'developer' }).text, /Developer da su parte por hecha/);
  assert.doesNotMatch(done({ reason: 'completed', role: 'qa' }).text, /Corrida/);
  assert.match(done({ reason: 'budget_exceeded', budget: 'tokens', role: 'developer' }).text, /se cortó \(budget_exceeded \(tokens\)\)/);
  // Trazas de antes del rol en 'done': como siempre.
  assert.match(done({ reason: 'completed' }).text, /Corrida 1 terminada/);
});

test('el Tech Lead y su plan se narran (ADR 0028)', () => {
  const ev = (type: 'phase' | 'plan', payload: Record<string, unknown>) =>
    narrateRunEvent(RUN, 1, { seq: 1, type, payload, at: AT })[0]!;

  assert.match(ev('phase', { role: 'tech_lead', round: 1 }).text, /Tech Lead lee el repo y parte la épica/);
  const ok = ev('plan', { ok: true, subtickets: 3, summary: 'área, perímetro y validaciones' });
  assert.match(ok.text, /propone 3 tickets: área, perímetro/);
  assert.equal(ok.tone, 'ok');
  const bad = ev('plan', { ok: false, subtickets: 0, summary: '', reason: 'depende de "9"' });
  assert.match(bad.text, /Plan inválido: depende de "9"/);
  assert.equal(bad.tone, 'fail');
});

test('los estados de la épica se narran: plan, aprobación, rechazo y DONE por los hijos', () => {
  const st = (from: string, to: string) =>
    narrateHistory({ id: 1, type: 'status_changed', payload: { from, to }, at: AT })[0]!.text;
  assert.match(st('IN_PROGRESS', 'PLANNED'), /espera que una persona lo apruebe/);
  assert.match(st('PLANNED', 'DELEGATED'), /tickets hijos están trabajando/);
  assert.match(st('PLANNED', 'ASSIGNED'), /Plan rechazado/);
  assert.match(st('DELEGATED', 'DONE'), /todos los tickets hijos terminaron/);
  assert.match(st('CHECKS_PASSED', 'DONE'), /CI aprobó/);
});

test('el turno mudo se narra como aviso (ADR 0030)', () => {
  const [line] = narrateRunEvent(RUN, 1, { seq: 1, type: 'silence_nudged', payload: {}, at: AT });
  assert.match(line!.text, /sin decir nada/);
  assert.equal(line!.tone, 'warn');
});

test('la historia nombra a quién creó el ticket y quién decidió el plan (ADR 0033)', () => {
  const h = (type: string, payload: Record<string, unknown>) =>
    narrateHistory({ id: 1, type, payload, at: AT } as Parameters<typeof narrateHistory>[0])[0]!.text;
  assert.match(h('created', { title: 'X', by: 'Dante' }), /creado por Dante/);
  assert.doesNotMatch(h('created', { title: 'X' }), /por/);
  assert.match(h('plan_decided', { decision: 'approved', by: 'Lea' }), /Lea aprobó el plan/);
  assert.match(h('plan_decided', { decision: 'rejected', by: 'Lea', feedback: 'juntá dos' }), /Lea rechazó el plan: juntá dos/);
  assert.match(h('plan_decided', { decision: 'edited', by: 'Lea' }), /Lea editó el plan/);
});
