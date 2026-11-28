import test from 'node:test';
import assert from 'node:assert/strict';
import { isOwner, passwordMatches, sessionToken } from './owner.js';

test('sin contrasena configurada (local) todos son duenos', () => {
  assert.equal(isOwner(undefined, undefined), true);
});

test('con contrasena, sin cookie o con una inventada se ve la demo', () => {
  assert.equal(isOwner(undefined, 's3creta'), false);
  assert.equal(isOwner('cualquier-cosa', 's3creta'), false);
});

test('la cookie correcta abre; cambiar la contrasena invalida la sesion', () => {
  const cookie = sessionToken('s3creta');
  assert.equal(isOwner(cookie, 's3creta'), true);
  assert.equal(isOwner(cookie, 'otra'), false);
});

test('la cookie no contiene la contrasena', () => {
  assert.doesNotMatch(sessionToken('s3creta'), /s3creta/);
});

test('el login compara la contrasena y sin contrasena configurada no hay login', () => {
  assert.equal(passwordMatches('s3creta', 's3creta'), true);
  assert.equal(passwordMatches('s3cret', 's3creta'), false);
  assert.equal(passwordMatches('', undefined), false);
});
