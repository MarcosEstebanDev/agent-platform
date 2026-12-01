import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReview, reviewFeedback, reviewTask } from './review.js';

test('un veredicto valido con comentarios se respeta', () => {
  const r = parseReview({
    verdict: 'request_changes',
    summary: 'Falta validar el cero',
    comments: [{ path: 'src/math.js', comment: 'divide(1, 0) tiene que lanzar' }],
  });
  assert.equal(r.verdict, 'request_changes');
  assert.deepEqual(r.comments, [{ path: 'src/math.js', comment: 'divide(1, 0) tiene que lanzar' }]);
});

test('pedir cambios sin decir nada no frena el trabajo: cuenta como aprobado', () => {
  assert.equal(parseReview({ verdict: 'request_changes', summary: '', comments: [] }).verdict, 'approve');
  assert.equal(parseReview({ verdict: 'request_changes', summary: '   ' }).verdict, 'approve');
});

test('pedir cambios con resumen y sin comentarios sigue siendo pedir cambios (ADR 0027)', () => {
  // El caso real de la demo del 2026-12-01: antes quedaba como "aprobado".
  const summary = 'El código no cumple completamente la tarea. Falta implementar toRoman y fromRoman.';
  const r = parseReview({ verdict: 'request_changes', summary });
  assert.equal(r.verdict, 'request_changes');
  assert.deepEqual(r.comments, []);
  // Al Developer le llega el resumen: es lo que hay que corregir.
  assert.match(reviewFeedback(r), /Falta implementar toRoman y fromRoman/);
});

test('un veredicto inventado o argumentos rotos no rompen nada', () => {
  assert.equal(parseReview({ verdict: 'quizas', summary: 'x' }).verdict, 'approve');
  const r = parseReview({ verdict: 'request_changes', summary: 1, comments: [null, 3, 'texto suelto', { comment: '' }] });
  assert.deepEqual(r.comments, [{ comment: 'texto suelto' }]);
  assert.equal(r.summary, '');
});

test('si el Reviewer no entrego revision, se sigue y se deja constancia', () => {
  const r = parseReview(null);
  assert.equal(r.verdict, 'approve');
  assert.equal(r.missing, true);
});

test('sin submit_review pero con texto, la revision en prosa pide cambios (ADR 0024)', () => {
  const r = parseReview(null, '**Problemas**\n1. No se eliminan acentos ni la ñ');
  assert.equal(r.verdict, 'request_changes');
  assert.equal(r.fromProse, true);
  assert.equal(r.missing, undefined);
  assert.match(r.comments[0]!.comment, /acentos ni la ñ/);
  assert.match(reviewFeedback(r), /acentos ni la ñ/, 'llega al Developer');
});

test('la prosa tiene su propio tope, mas largo que un comentario', () => {
  assert.equal(parseReview(null, 'x'.repeat(5000)).comments[0]!.comment.length, 2000);
});

test('un texto vacio no es una revision', () => {
  assert.equal(parseReview(null, '   ').missing, true);
});

test('los comentarios tienen tope de cantidad y de largo', () => {
  const r = parseReview({
    verdict: 'request_changes',
    summary: 's',
    comments: Array.from({ length: 30 }, () => ({ comment: 'x'.repeat(2000) })),
  });
  assert.equal(r.comments.length, 10);
  assert.equal(r.comments[0]!.comment.length, 500);
});

test('la tarea del Reviewer trae la del ticket y lo que cambio', () => {
  const t = reviewTask('Agrega divide(a, b)', { files: ['src/math.js'], deleted: ['old.js'] });
  assert.match(t, /Agrega divide\(a, b\)/);
  assert.match(t, /- src\/math\.js/);
  assert.match(t, /borró:\n- old\.js/);
  assert.match(t, /submit_review/);
});

test('el feedback para el Developer lista cada comentario con su archivo', () => {
  const f = reviewFeedback({
    verdict: 'request_changes',
    summary: 'Falta un caso',
    comments: [{ path: 'src/math.js', comment: 'validar el cero' }, { comment: 'agregar el test' }],
  });
  assert.match(f, /- src\/math\.js: validar el cero/);
  assert.match(f, /- agregar el test/);
  assert.match(f, /tu trabajo anterior sigue ahí/);
});
