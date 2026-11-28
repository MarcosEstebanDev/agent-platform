import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration } from '../src/duration.js';

test('unidades sueltas', () => {
  assert.equal(parseDuration('45s'), 45);
  assert.equal(parseDuration('2m'), 120);
  assert.equal(parseDuration('1h'), 3600);
});
test('combinaciones', () => {
  assert.equal(parseDuration('1h30m'), 5400);
  assert.equal(parseDuration('2m5s'), 125);
});
test('invalidos lanzan', () => {
  for (const bad of ['', 'abc', '5x', '1.5h']) assert.throws(() => parseDuration(bad), Error, bad);
});
