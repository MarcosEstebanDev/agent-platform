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

test('pedir cambios sin decir cuales no frena el trabajo: cuenta como aprobado', () => {
  assert.equal(parseReview({ verdict: 'request_changes', summary: 'meh', comments: [] }).verdict, 'approve');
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
