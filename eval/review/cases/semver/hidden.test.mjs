import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSemver } from '../src/semver.js';

test('compara major, minor y patch como números', () => {
  assert.equal(compareSemver('1.0.0', '2.0.0'), -1);
  assert.equal(compareSemver('1.10.0', '1.9.0'), 1);
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
});
test('la metadata de build se ignora', () => {
  assert.equal(compareSemver('1.0.0+a', '1.0.0+b'), 0);
  assert.equal(compareSemver('1.0.0-rc.1+x', '1.0.0-rc.1'), 0);
});
test('con prerelease es menor que sin prerelease', () => {
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0', '1.0.0-rc.1'), 1);
});
test('identificadores numéricos se comparan como números', () => {
  assert.equal(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10'), -1);
});
test('numérico es menor que alfanumérico, alfanuméricos en ASCII', () => {
  assert.equal(compareSemver('1.0.0-1', '1.0.0-alpha'), -1);
  assert.equal(compareSemver('1.0.0-beta', '1.0.0-alpha'), 1);
  assert.equal(compareSemver('1.0.0-Beta', '1.0.0-alpha'), -1);
});
test('con todo igual, más identificadores es mayor', () => {
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
});
test('el orden de la especificación', () => {
  const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  for (let i = 0; i < order.length - 1; i++) assert.equal(compareSemver(order[i], order[i + 1]), -1, `${order[i]} < ${order[i + 1]}`);
});
test('versiones inválidas lanzan TypeError', () => {
  for (const bad of ['1.2', 'v1.0.0', '01.0.0', '1.0.0-', '']) {
    assert.throws(() => compareSemver(bad, '1.0.0'), TypeError, bad);
    assert.throws(() => compareSemver('1.0.0', bad), TypeError, bad);
  }
});
