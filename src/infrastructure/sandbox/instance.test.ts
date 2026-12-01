import test from 'node:test';
import assert from 'node:assert/strict';
import { INSTANCE_LABEL, instanceIdFor, managedFilterArgs } from './instance.js';

test('dos bases distintas son dos instancias; la misma base, una sola', () => {
  const local = instanceIdFor('postgresql://u:p@localhost:5433/agent_platform');
  const railway = instanceIdFor('postgresql://u:p@hayabusa.proxy.rlwy.net:23793/railway');
  assert.notEqual(local, railway);
  assert.equal(local, instanceIdFor('postgresql://otro:clave@localhost:5433/agent_platform'));
});

test('la contraseña no entra en la identidad ni en el label', () => {
  const a = instanceIdFor('postgresql://u:secreto1@db:5432/x');
  const b = instanceIdFor('postgresql://u:secreto2@db:5432/x');
  assert.equal(a, b);
  assert.doesNotMatch(a, /secreto/);
  assert.match(a, /^[0-9a-f]{12}$/);
});

test('SANDBOX_INSTANCE la pisa, saneada para un label de Docker', () => {
  assert.equal(instanceIdFor('postgresql://u:p@db:5432/x', 'demo railway'), 'demo-railway');
  assert.equal(instanceIdFor(undefined), instanceIdFor(undefined), 'sin base, una identidad estable');
});

test('el janitor filtra por corrida Y por instancia', () => {
  assert.deepEqual(managedFilterArgs('agent-platform.run', 'abc'), [
    '--filter',
    'label=agent-platform.run',
    '--filter',
    `label=${INSTANCE_LABEL}=abc`,
  ]);
});
