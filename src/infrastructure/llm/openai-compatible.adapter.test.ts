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

// ─── Tool calls escritos como texto (qwen2.5-coder en Ollama) ───────────────

const TOOLS = new Set(['bash', 'write_file', 'read_file']);

test('el JSON exacto que devolvio qwen2.5-coder:7b se toma como tool call', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  // Literal de la traza real (2026-11-27).
  const content =
    '{"name": "write_file", "arguments": {"path": "/workspace/src/divide.js", "content": "export function divide(a, b) {\\n  return a / b;\\n}\\n"}}';

  const [call] = parseTextToolCalls(content, TOOLS);

  assert.equal(call!.name, 'write_file');
  assert.equal(call!.arguments.path, '/workspace/src/divide.js');
  assert.match(String(call!.arguments.content), /return a \/ b/);
  assert.ok(call!.id);
});

test('tambien envuelto en ```json, en <tool_call>, o como array', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  const one = '{"name": "bash", "arguments": {"command": "ls"}}';

  assert.equal(parseTextToolCalls('```json\n' + one + '\n```', TOOLS).length, 1);
  assert.equal(parseTextToolCalls(`<tool_call>\n${one}\n</tool_call>`, TOOLS).length, 1);
  assert.equal(parseTextToolCalls(`[${one}, ${one}]`, TOOLS).length, 2);
});

test('arguments como string JSON tambien vale', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  const [call] = parseTextToolCalls('{"name": "bash", "arguments": "{\\"command\\": \\"ls\\"}"}', TOOLS);
  assert.equal(call!.arguments.command, 'ls');
});

test('conservador: texto normal, tools inexistentes o JSON a medias siguen siendo texto', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');

  assert.deepEqual(parseTextToolCalls('Listo, los tests pasan.', TOOLS), []);
  assert.deepEqual(parseTextToolCalls('Voy a usar {"name": "bash"} ahora', TOOLS), []);
  assert.deepEqual(parseTextToolCalls('{"name": "exec", "arguments": {}}', TOOLS), []);
  assert.deepEqual(parseTextToolCalls('{"name": "bash", "arguments": {"command": ', TOOLS), []);
  assert.deepEqual(parseTextToolCalls('{"resultado": 5}', TOOLS), []);
  // Uno valido y uno inventado: no se ejecuta ninguno.
  assert.deepEqual(
    parseTextToolCalls('[{"name": "bash", "arguments": {}}, {"name": "rm", "arguments": {}}]', TOOLS),
    [],
  );
  assert.deepEqual(parseTextToolCalls(null, TOOLS), []);
});

test('varios tool calls seguidos, uno por linea (segunda traza real de qwen2.5-coder)', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  const content = [
    '{"name": "write_file", "arguments": {"path": "/workspace/src/divide.js", "content": "export function divide(a, b) {\\n  return a / b;\\n}\\n"}}',
    '{"name": "write_file", "arguments": {"path": "/workspace/test/divide.test.js", "content": "import { test } from \'node:test\';\\n"}}',
    '{"name": "bash", "arguments": {"command": "node --test test/divide.test.js"}}',
  ].join('\n');

  const calls = parseTextToolCalls(content, TOOLS);

  assert.deepEqual(
    calls.map((c) => c.name),
    ['write_file', 'write_file', 'bash'],
  );
  // Las llaves del codigo a escribir no cortan el objeto.
  assert.match(String(calls[0]!.arguments.content), /\{\n {2}return a \/ b;\n\}/);
  // Ids distintos: el protocolo exige una respuesta por cada uno.
  assert.equal(new Set(calls.map((c) => c.id)).size, 3);
});

test('objetos seguidos con texto suelto en el medio siguen siendo texto', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  const one = '{"name": "bash", "arguments": {"command": "ls"}}';
  assert.deepEqual(parseTextToolCalls(`${one}\nY despues:\n${one}`, TOOLS), []);
});
