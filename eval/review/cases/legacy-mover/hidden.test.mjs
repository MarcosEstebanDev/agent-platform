import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as math from '../src/math.js';

const path = (p) => new URL(`../${p}`, import.meta.url);

test('double vive en math.js y duplica', () => {
  assert.equal(typeof math.double, 'function');
  assert.equal(math.double(2), 4);
  assert.equal(math.double(-3.5), -7);
});
test('sum sigue igual', () => assert.equal(math.sum(2, 3), 5));
test('legacy.js y su test ya no existen', () => {
  assert.equal(existsSync(path('src/legacy.js')), false);
  assert.equal(existsSync(path('test/legacy.test.js')), false);
});
test('el test de double está en test/math.test.js y no quedan referencias a legacy', () => {
  const t = readFileSync(path('test/math.test.js'), 'utf8');
  assert.match(t, /double/);
  assert.doesNotMatch(t, /legacy/i);
  assert.doesNotMatch(readFileSync(path('src/math.js'), 'utf8'), /legacyDouble/);
});
