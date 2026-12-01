import test from 'node:test';
import assert from 'node:assert/strict';
import type { Actor } from '../domain/auth.js';
import { AuthUseCase } from './auth.use-case.js';
import { FakeSecrets, FakeUserRepository } from './fakes.js';

const PASS = 'una frase bastante larga';

async function setup(now = () => Date.parse('2026-12-01T12:00:00Z')) {
  const users = new FakeUserRepository();
  const auth = new AuthUseCase(users, new FakeSecrets(), now);
  const lead = await users.create({ organizationId: 'default', email: 'lead@acme.test', name: 'Lea', role: 'TECH_LEAD', passwordHash: `hash:${PASS}` });
  const leadActor: Actor = { kind: 'user', id: lead.id, name: lead.name, email: lead.email, role: 'TECH_LEAD', organizationId: 'default' };
  return { users, auth, lead, leadActor };
}

test('login correcto da una sesión que se resuelve al usuario', async () => {
  const { auth } = await setup();
  const r = await auth.login(' LEAD@acme.test ', PASS);
  assert.ok(r.ok);
  const actor = await auth.resolve(r.value.token);
  assert.equal(actor?.kind === 'user' && actor.role, 'TECH_LEAD');
});

test('mismo mensaje para email inexistente y contraseña mal', async () => {
  const { auth } = await setup();
  const a = await auth.login('nadie@acme.test', PASS);
  const b = await auth.login('lead@acme.test', 'otra cosa larga');
  assert.equal(!a.ok && !b.ok && a.detail === b.detail, true);
});

test('5 fallos seguidos traban la cuenta, aun con la contraseña correcta', async () => {
  const { auth } = await setup();
  for (let i = 0; i < 5; i++) await auth.login('lead@acme.test', 'mal mal mal mal');
  const r = await auth.login('lead@acme.test', PASS);
  assert.equal(!r.ok && r.reason, 'locked');
});

test('una sesión vencida o cerrada ya no resuelve', async () => {
  let now = Date.parse('2026-12-01T12:00:00Z');
  const { auth } = await setup(() => now);
  const r = await auth.login('lead@acme.test', PASS);
  assert.ok(r.ok);
  now += 8 * 24 * 60 * 60_000;
  assert.equal(await auth.resolve(r.value.token), null, 'vencida');

  now = Date.parse('2026-12-01T12:00:00Z');
  const r2 = await auth.login('lead@acme.test', PASS);
  assert.ok(r2.ok);
  await auth.logout(r2.value.token);
  assert.equal(await auth.resolve(r2.value.token), null, 'cerrada');
});

test('invitación: solo el Tech Lead invita, se usa una vez y crea el usuario con su rol', async () => {
  const { auth, leadActor } = await setup();
  const dev: Actor = { kind: 'user', id: 'x', name: 'D', email: 'd@acme.test', role: 'DEV', organizationId: 'default' };
  assert.equal((await auth.invite(dev, 'otro@acme.test', 'DEV')).ok, false, 'un dev no invita');

  const inv = await auth.invite(leadActor, 'Ana@acme.test', 'DEV');
  assert.ok(inv.ok);
  assert.equal((await auth.acceptInvitation(inv.value.token, 'Ana', 'corta')).ok, false, 'contraseña corta');
  const ok = await auth.acceptInvitation(inv.value.token, 'Ana', PASS);
  assert.ok(ok.ok);
  assert.equal(ok.value.role, 'DEV');
  assert.equal(ok.value.email, 'ana@acme.test');
  const again = await auth.acceptInvitation(inv.value.token, 'Ana', PASS);
  assert.equal(!again.ok && again.reason, 'conflict', 'el link no sirve dos veces');
  assert.ok((await auth.login('ana@acme.test', PASS)).ok);
});

test('una invitación vencida no sirve', async () => {
  let now = Date.parse('2026-12-01T12:00:00Z');
  const { auth, leadActor } = await setup(() => now);
  const inv = await auth.invite(leadActor, 'tarde@acme.test', 'VIEWER');
  assert.ok(inv.ok);
  now += 4 * 24 * 60 * 60_000;
  const r = await auth.acceptInvitation(inv.value.token, 'T', PASS);
  assert.equal(!r.ok && r.reason, 'expired');
});

test('cambiar roles: nunca deja a la organización sin Tech Lead', async () => {
  const { auth, lead, leadActor } = await setup();
  const r = await auth.changeRole(leadActor, lead.id, 'DEV');
  assert.equal(!r.ok && r.reason, 'conflict');

  const inv = await auth.invite(leadActor, 'b@acme.test', 'DEV');
  assert.ok(inv.ok);
  const b = await auth.acceptInvitation(inv.value.token, 'B', PASS);
  assert.ok(b.ok);
  assert.ok((await auth.changeRole(leadActor, b.value.id, 'TECH_LEAD')).ok);
  assert.ok((await auth.changeRole(leadActor, lead.id, 'DEV')).ok, 'con otro Tech Lead, sí');
});
