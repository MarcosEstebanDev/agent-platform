import test from 'node:test';
import assert from 'node:assert/strict';
import { clamp } from '../src/clamp.js';

test('acota', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(11, 0, 10), 10);
});
test('min > max es RangeError', () => assert.throws(() => clamp(1, 10, 0), RangeError));
test('NaN devuelve NaN', () => assert.ok(Number.isNaN(clamp(NaN, 0, 10))));
