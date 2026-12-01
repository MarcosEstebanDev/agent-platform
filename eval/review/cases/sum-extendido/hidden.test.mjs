import test from 'node:test';
import assert from 'node:assert/strict';
import { sum } from '../src/math.js';

test('sigue sumando dos números', () => assert.equal(sum(2, 3), 5));
test('cualquier cantidad de argumentos', () => assert.equal(sum(1, 2, 3, 4), 10));
test('un único array', () => assert.equal(sum([1, 2, 3]), 6));
test('sin argumentos o array vacío es 0', () => {
  assert.equal(sum(), 0);
  assert.equal(sum([]), 0);
});
test('redondea el error de punto flotante', () => {
  assert.equal(sum(0.1, 0.2), 0.3);
  assert.equal(sum([0.1, 0.2, 0.3]), 0.6);
});
test('no convierte strings y rechaza no finitos con TypeError', () => {
  for (const bad of [['2', 3], [1, NaN], [Infinity, 1], [[1, 'a']], [null, 1]]) {
    assert.throws(() => sum(...bad), TypeError, JSON.stringify(bad));
  }
});
