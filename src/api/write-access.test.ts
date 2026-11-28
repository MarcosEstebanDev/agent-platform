import test from 'node:test';
import assert from 'node:assert/strict';
import { decideWrite, presentedKey } from './write-access.js';

const KEY = 'clave-larga-de-prueba';
const base = { presented: undefined, apiKey: KEY, production: true };

test('leer es publico: es la demo', () => {
  assert.equal(decideWrite({ ...base, method: 'GET', path: '/tickets' }), 'allow');
  assert.equal(decideWrite({ ...base, method: 'GET', path: '/tickets/calendar?from=x' }), 'allow');
});

test('escribir sin key, o con una equivocada, no pasa', () => {
  assert.equal(decideWrite({ ...base, method: 'POST', path: '/tickets' }), 'unauthorized');
  assert.equal(
    decideWrite({ ...base, method: 'POST', path: '/tickets/1/run', presented: 'otra' }),
    'unauthorized',
  );
});

test('con la key correcta se escribe', () => {
  assert.equal(decideWrite({ ...base, method: 'POST', path: '/tickets', presented: KEY }), 'allow');
});

test('el webhook de GitHub se autentica con su firma, no con la key', () => {
  assert.equal(decideWrite({ ...base, method: 'POST', path: '/webhooks/github' }), 'allow');
  // Pero solo esa ruta exacta.
  assert.equal(decideWrite({ ...base, method: 'POST', path: '/webhooks/github-x' }), 'unauthorized');
});

test('en produccion sin API_KEY no se escribe; en local sigue como antes', () => {
  const sinKey = { method: 'POST', path: '/tickets', presented: undefined, apiKey: undefined };
  assert.equal(decideWrite({ ...sinKey, production: true }), 'not_configured');
  assert.equal(decideWrite({ ...sinKey, production: false }), 'allow');
});

test('la key viaja por Bearer o por x-api-key', () => {
  assert.equal(presentedKey({ authorization: `Bearer ${KEY}` }), KEY);
  assert.equal(presentedKey({ 'x-api-key': KEY }), KEY);
  assert.equal(presentedKey({ authorization: 'Basic abc' }), undefined);
});
