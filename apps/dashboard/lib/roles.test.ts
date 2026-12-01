import test from 'node:test';
import assert from 'node:assert/strict';
import { can, type Viewer } from './roles.js';

const v = (role: Viewer['role']): Viewer => ({ id: 'u', name: 'X', email: 'x@acme.test', role });

test('el dashboard muestra los mismos permisos que aplica la API (ADR 0033)', () => {
  assert.equal(can(v('TECH_LEAD'), 'plan:decide'), true);
  assert.equal(can(v('DEV'), 'ticket:create'), true);
  assert.equal(can(v('DEV'), 'plan:decide'), false);
  assert.equal(can(v('VIEWER'), 'ticket:run'), false);
  assert.equal(can(null, 'ticket:create'), false);
});
