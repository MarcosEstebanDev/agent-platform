import test from 'node:test';
import assert from 'node:assert/strict';
import { actorName, can, decideAccess, isEmail, normalizeEmail, passwordProblem, type Actor } from './auth.js';

const user = (role: 'TECH_LEAD' | 'DEV' | 'VIEWER'): Actor => ({
  kind: 'user',
  id: 'u',
  name: 'Ana',
  email: 'ana@acme.test',
  role,
  organizationId: 'org',
});

test('los permisos de cada rol, como en NEGOCIO.md', () => {
  assert.equal(can(user('TECH_LEAD'), 'plan:decide'), true);
  assert.equal(can(user('TECH_LEAD'), 'users:manage'), true);
  assert.equal(can(user('DEV'), 'ticket:create'), true, 'un dev crea tickets y épicas');
  assert.equal(can(user('DEV'), 'ticket:run'), true);
  assert.equal(can(user('DEV'), 'plan:decide'), false, '...pero no aprueba planes');
  assert.equal(can(user('DEV'), 'users:manage'), false);
  assert.equal(can(user('VIEWER'), 'ticket:create'), false);
  assert.equal(can({ kind: 'service' }, 'plan:decide'), true, 'la API key puede todo, como antes');
  assert.equal(can(null, 'ticket:create'), false);
});

test('leer es público; escribir pide actor y permiso', () => {
  assert.deepEqual(decideAccess({ method: 'GET', required: undefined, actor: null }), { allow: true });
  assert.deepEqual(decideAccess({ method: 'POST', required: 'public', actor: null }), { allow: true });

  const anon = decideAccess({ method: 'POST', required: 'ticket:create', actor: null });
  assert.equal(anon.allow, false);
  if (!anon.allow) assert.equal(anon.status, 401);

  const viewer = decideAccess({ method: 'POST', required: 'ticket:create', actor: user('VIEWER') });
  assert.equal(viewer.allow, false);
  if (!viewer.allow) assert.equal(viewer.status, 403);

  assert.equal(decideAccess({ method: 'POST', required: 'ticket:create', actor: user('DEV') }).allow, true);
});

test('una ruta de escritura sin permiso declarado queda cerrada, aun para un Tech Lead', () => {
  const r = decideAccess({ method: 'POST', required: undefined, actor: user('TECH_LEAD') });
  assert.equal(r.allow, false);
  if (!r.allow) assert.equal(r.status, 403);
});

test('contraseñas, emails y nombres para la historia', () => {
  assert.match(passwordProblem('corta') ?? '', /al menos 10/);
  assert.equal(passwordProblem('una frase bastante larga'), null);
  assert.equal(normalizeEmail('  Ana@ACME.test '), 'ana@acme.test');
  assert.equal(isEmail('ana@acme.test'), true);
  assert.equal(isEmail('ana@'), false);
  assert.equal(actorName(user('DEV')), 'Ana');
  assert.equal(actorName({ kind: 'service' }), 'la API key');
});
