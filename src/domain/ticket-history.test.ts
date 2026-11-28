import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryEvent } from './ticket-history.js';

test('deliveryEvent guarda solo lo que cambio', () => {
  assert.deepEqual(deliveryEvent({ prNumber: 4, prUrl: 'https://x/pull/4', branch: undefined }), {
    type: 'delivery',
    changes: { prNumber: 4, prUrl: 'https://x/pull/4' },
  });
});

test('deliveryEvent conserva los null: borrar un motivo tambien es historia', () => {
  assert.deepEqual(deliveryEvent({ statusReason: null }), {
    type: 'delivery',
    changes: { statusReason: null },
  });
});

test('deliveryEvent sin cambios no genera evento', () => {
  assert.equal(deliveryEvent({}), null);
  assert.equal(deliveryEvent({ branch: undefined }), null);
});

test('deliveryEvent serializa la fecha y recorta el feedback de CI', () => {
  const event = deliveryEvent({
    checksStartedAt: new Date('2026-11-27T12:00:00Z'),
    gateFeedback: 'x'.repeat(5_000),
  });
  assert.ok(event && event.type === 'delivery');
  assert.equal(event.changes.checksStartedAt, '2026-11-27T12:00:00.000Z');
  assert.equal(event.changes.gateFeedback?.length, 1_000);
});
