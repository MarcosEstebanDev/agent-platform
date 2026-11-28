import test from 'node:test';
import assert from 'node:assert/strict';
import { toolCallRejection } from './openai-compatible.adapter.js';

// Cuerpos reales de Groq, recortados (verificacion del 2026-11-27).

test('400 tool_use_failed por JSON roto es un rechazo del tool call', () => {
  const body = JSON.stringify({
    error: {
      message: 'Failed to parse tool call arguments as JSON',
      type: 'invalid_request_error',
      code: 'tool_use_failed',
      failed_generation: '{"name": "bash", "arguments": {"command": "ls',
    },
  });
  assert.equal(toolCallRejection(400, body), 'Failed to parse tool call arguments as JSON');
});

test('400 tool_use_failed por una tool inexistente es un rechazo del tool call', () => {
  const body = JSON.stringify({
    error: {
      message: "Tool call validation failed: attempted to call tool 'exec' which was not in request.tools",
      code: 'tool_use_failed',
    },
  });
  assert.match(toolCallRejection(400, body) ?? '', /'exec'/);
});

test('otro 400 (request mal armado por nosotros) no es un rechazo: sigue siendo error', () => {
  const body = JSON.stringify({ error: { message: 'model is required', code: 'invalid_request' } });
  assert.equal(toolCallRejection(400, body), null);
});

test('un 429 o un 5xx nunca es rechazo del tool call', () => {
  const body = JSON.stringify({ error: { code: 'tool_use_failed', message: 'x' } });
  assert.equal(toolCallRejection(429, body), null);
  assert.equal(toolCallRejection(502, body), null);
});

test('un cuerpo que no es JSON no es un rechazo', () => {
  assert.equal(toolCallRejection(400, '<html>Bad Request</html>'), null);
});

test('429 y 5xx son transitorios (habilitan el respaldo); 4xx no', async () => {
  const { isUnavailable } = await import('./openai-compatible.adapter.js');
  assert.equal(isUnavailable(429), true);
  assert.equal(isUnavailable(503), true);
  assert.equal(isUnavailable(401), false);
  assert.equal(isUnavailable(404), false);
});
