import test from 'node:test';
import assert from 'node:assert/strict';
import { redactUrl } from './redact-url.js';

test('tapa la contraseña y deja host, puerto y usuario', () => {
  assert.equal(
    redactUrl('redis://default:s3cr3t@shinkansen.proxy.rlwy.net:25371'),
    'redis://default:***@shinkansen.proxy.rlwy.net:25371',
  );
});

test('una URL sin contraseña queda igual', () => {
  assert.equal(redactUrl('redis://localhost:6379'), 'redis://localhost:6379');
});

test('si no se puede parsear no devuelve el texto original', () => {
  assert.equal(redactUrl('no es una url :s3cr3t@'), '<url invalida>');
});
