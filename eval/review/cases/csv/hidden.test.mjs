import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.js';

test('filas y columnas simples', () => {
  assert.deepEqual(parseCsv('a,b\nc,d'), [['a', 'b'], ['c', 'd']]);
});
test('acepta \r\n como separador de filas', () => {
  assert.deepEqual(parseCsv('a,b\r\nc,d'), [['a', 'b'], ['c', 'd']]);
});
test('comillas con coma, salto de línea y comillas escapadas', () => {
  assert.deepEqual(parseCsv('"x,y","l1\nl2","a ""b"" c"'), [['x,y', 'l1\nl2', 'a "b" c']]);
});
test('conserva campos vacíos', () => {
  assert.deepEqual(parseCsv('a,,b'), [['a', '', 'b']]);
  assert.deepEqual(parseCsv(',\n'), [['', '']]);
});
test('el salto de línea final no agrega fila', () => {
  assert.deepEqual(parseCsv('a,b\n'), [['a', 'b']]);
  assert.deepEqual(parseCsv('a,b\r\n'), [['a', 'b']]);
});
test('texto vacío es []', () => assert.deepEqual(parseCsv(''), []));
test('comilla sin cerrar es SyntaxError', () => {
  assert.throws(() => parseCsv('"abc'), SyntaxError);
  assert.throws(() => parseCsv('a,"b\nc'), SyntaxError);
});
