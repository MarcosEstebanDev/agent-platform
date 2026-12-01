import test from 'node:test';
import assert from 'node:assert/strict';
import { esPar } from '../src/paridad.js';

test('pares e impares, con negativos y cero', () => {
  assert.equal(esPar(2), true);
  assert.equal(esPar(7), false);
  assert.equal(esPar(0), true);
  assert.equal(esPar(-3), false);
  assert.equal(esPar(-4), true);
});
test('un decimal es TypeError (is-odd tira Error común)', () => {
  assert.throws(() => esPar(2.5), TypeError);
});
test('un string, aunque sea numérico, es TypeError (is-odd lo acepta)', () => {
  assert.throws(() => esPar('2'), TypeError);
  assert.throws(() => esPar('abc'), TypeError);
});
test('NaN, null y undefined son TypeError', () => {
  for (const bad of [NaN, null, undefined]) assert.throws(() => esPar(bad), TypeError, String(bad));
});
