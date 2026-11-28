import test from 'node:test';
import assert from 'node:assert/strict';
import { average } from '../src/stats.js';

test('promedio', () => assert.equal(average([1, 2, 3, 4]), 2.5));
test('vacio es null', () => assert.equal(average([]), null));
test('no finitos lanzan TypeError', () => {
  assert.throws(() => average([1, '2']), TypeError);
  assert.throws(() => average([1, Infinity]), TypeError);
  assert.throws(() => average([1, NaN]), TypeError);
});
