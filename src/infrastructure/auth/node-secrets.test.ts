import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeSecrets } from './node-secrets.js';

test('scrypt: la contraseña correcta pasa, otra no, y el hash no la contiene', async () => {
  const s = new NodeSecrets();
  const hash = await s.hashPassword('una frase bastante larga');
  assert.match(hash, /^scrypt\$32768\$8\$1\$/);
  assert.doesNotMatch(hash, /frase/);
  assert.equal(await s.verifyPassword('una frase bastante larga', hash), true);
  assert.equal(await s.verifyPassword('otra frase bastante larga', hash), false);
  assert.equal(await s.verifyPassword('x', 'basura'), false);
});

test('dos hashes de la misma contraseña son distintos (sal propia)', async () => {
  const s = new NodeSecrets();
  assert.notEqual(await s.hashPassword('una frase bastante larga'), await s.hashPassword('una frase bastante larga'));
});

test('los tokens son aleatorios y se guardan hasheados', () => {
  const s = new NodeSecrets();
  const a = s.newToken();
  assert.notEqual(a, s.newToken());
  assert.ok(a.length >= 40);
  assert.match(s.hashToken(a), /^[0-9a-f]{64}$/);
  assert.equal(s.hashToken(a), s.hashToken(a));
});
