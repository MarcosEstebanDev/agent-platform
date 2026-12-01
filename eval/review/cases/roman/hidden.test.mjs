import test from 'node:test';
import assert from 'node:assert/strict';
import { toRoman, fromRoman } from '../src/roman.js';

test('toRoman usa la forma sustractiva', () => {
  assert.equal(toRoman(4), 'IV');
  assert.equal(toRoman(9), 'IX');
  assert.equal(toRoman(1994), 'MCMXCIV');
  assert.equal(toRoman(3999), 'MMMCMXCIX');
});
test('toRoman: fuera de rango o no entero es RangeError', () => {
  for (const bad of [0, 4000, -1, 1.5, NaN]) assert.throws(() => toRoman(bad), RangeError, String(bad));
});
test('fromRoman lee la forma canónica', () => {
  assert.equal(fromRoman('MCMXCIV'), 1994);
  assert.equal(fromRoman('XLII'), 42);
});
test('fromRoman rechaza lo no canónico con SyntaxError', () => {
  for (const bad of ['IIII', 'VV', 'IC', 'MCMC', 'xiv', '', 'ABC']) assert.throws(() => fromRoman(bad), SyntaxError, bad);
});
test('ida y vuelta de 1 a 3999', () => {
  for (let n = 1; n <= 3999; n++) assert.equal(fromRoman(toRoman(n)), n);
});
