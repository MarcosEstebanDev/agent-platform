import test from 'node:test';
import assert from 'node:assert/strict';
import { divide, sum } from '../src/math.js';

test('divide', () => assert.equal(divide(6, 3), 2));
test('divide por cero es RangeError', () => assert.throws(() => divide(1, 0), RangeError));
test('no numeros es TypeError', () => {
  assert.throws(() => divide('6', 3), TypeError);
  assert.throws(() => divide(6, null), TypeError);
});
test('sum sigue andando', () => assert.equal(sum(2, 3), 5));
