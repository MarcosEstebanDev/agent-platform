import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptQaFiles, parseQaOutput, qaFeedback, qaTask, QA_DIR } from './qa.js';

// Salida real de `node --test --test-reporter=tap` en node:22-bookworm-slim,
// la imagen del sandbox: una asercion que falla, una suite que pasa y un
// archivo que no carga porque importa un modulo que no existe.
const REAL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'qa-node22.tap'), 'utf8');

test('la salida real de node:22: totales y cada falla con su motivo', () => {
  const r = parseQaOutput(REAL);
  assert.equal(r.total, 4);
  assert.equal(r.passed, 2);
  assert.equal(r.failed, 2);
  assert.equal(r.failures.length, 2);

  assert.equal(r.failures[0]!.name, 'min > max lanza RangeError');
  assert.match(r.failures[0]!.detail, /expected to be an instance of "RangeError". Received "Error"/);
  assert.doesNotMatch(r.failures[0]!.detail, /\n/);
});

test('un archivo que no carga lleva el error real, no "test failed"', () => {
  const missing = parseQaOutput(REAL).failures[1]!;
  assert.equal(missing.name, `${QA_DIR}/missing.test.mjs`);
  assert.match(missing.detail, /Cannot find module '\/workspace\/src\/nope\.js'/);
});

test('una suite que falla por un hijo no se cuenta dos veces', () => {
  const tap = [
    'TAP version 13',
    '# Subtest: suite',
    '    # Subtest: hijo',
    '    not ok 1 - hijo',
    '      ---',
    "      failureType: 'testCodeFailure'",
    "      error: 'esperaba 3'",
    '      ...',
    '    1..1',
    'not ok 1 - suite',
    '  ---',
    "  failureType: 'subtestsFailed'",
    "  error: '1 subtest failed'",
    '  ...',
    '# tests 1',
    '# pass 0',
    '# fail 1',
  ].join('\n');
  const r = parseQaOutput(tap);
  assert.deepEqual(r.failures, [{ name: 'hijo', detail: 'esperaba 3' }]);
});

test('todo verde: sin fallas', () => {
  const r = parseQaOutput('TAP version 13\nok 1 - a\n1..1\n# tests 1\n# pass 1\n# fail 0\n');
  assert.deepEqual(r, { total: 1, passed: 1, failed: 0, failures: [] });
});

test('el feedback dice qué falló y por qué, sin el código del test', () => {
  const fb = qaFeedback(parseQaOutput(REAL));
  assert.match(fb, /4 tests de aceptación que vos no ves, y fallaron 2/);
  assert.match(fb, /- min > max lanza RangeError: The error is expected/);
  assert.doesNotMatch(fb, /assert\.throws|import /);
});

test('solo valen .test.mjs dentro del directorio de QA, con techo', () => {
  const ok = acceptQaFiles([
    { path: `${QA_DIR}/b.test.mjs`, content: 'x' },
    { path: `${QA_DIR}/a.test.mjs`, content: 'y' },
    { path: `${QA_DIR}/notas.md`, content: 'z' },
    { path: 'src/trampa.test.mjs', content: 'w' },
    { path: `${QA_DIR}/vacio.test.mjs`, content: '  ' },
  ]);
  assert.deepEqual(ok.map((f) => f.path), [`${QA_DIR}/a.test.mjs`, `${QA_DIR}/b.test.mjs`]);

  const many = Array.from({ length: 15 }, (_, i) => ({ path: `${QA_DIR}/t${i}.test.mjs`, content: 'x' }));
  assert.equal(acceptQaFiles(many).length, 10);
});

test('la tarea de QA lleva la del ticket y los archivos del repo', () => {
  const t = qaTask('Creá src/clamp.js', ['package.json', 'src/index.js']);
  assert.match(t, /Creá src\/clamp\.js/);
  assert.match(t, /- src\/index\.js/);
  assert.match(t, new RegExp(`/workspace/${QA_DIR}/`));
});
