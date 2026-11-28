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

test('objetos seguidos con texto suelto en el medio: desde el ADR 0023 son tool calls', async () => {
  // Antes (ADR 0017) esto era texto. El eval 2 mostro que asi responde
  // qwen2.5-coder:7b, y con la regla vieja el respaldo local no hacia nada.
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  const one = '{"name": "bash", "arguments": {"command": "ls"}}';
  assert.equal(parseTextToolCalls(`${one}\nY despues:\n${one}`, TOOLS).length, 2);
});

// ─── Groq 2026-11-28: prosa en vez de tool call, y 429 por minuto ───────────

test('400 output_parse_failed (prosa en vez de tool call) es un rechazo, con lo que escribio', () => {
  // Literal de agent_runs.error de la verificacion real.
  const body = JSON.stringify({
    error: {
      message:
        "Parsing failed. The model generated output that could not be parsed. Please adjust your prompt. See 'failed_generation' for more details.",
      type: 'invalid_request_error',
      code: 'output_parse_failed',
      failed_generation:
        "We need to make it executable and add script entry to package.json. Let's chmod +x.",
    },
  });
  const reason = toolCallRejection(400, body) ?? '';
  assert.match(reason, /llama a una tool/);
  assert.match(reason, /Let's chmod \+x/);
});

test('el tiempo de espera de un 429 sale del header o del cuerpo de Groq', async () => {
  const { retryAfterMs } = await import('./openai-compatible.adapter.js');
  assert.equal(retryAfterMs('3', ''), 3000);
  assert.equal(retryAfterMs(null, 'Please try again in 8.25s. Need more tokens?'), 8250);
  assert.equal(retryAfterMs(null, 'Please try again in 2m30.5s.'), 150_500);
  assert.equal(retryAfterMs(null, 'Rate limit reached'), null);
});

/** Un fetch falso que devuelve las respuestas en orden. */
function scriptedFetch(responses: Array<() => Response>) {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => responses[calls++]!()) as typeof fetch;
  return { calls: () => calls, restore: () => (globalThis.fetch = original) };
}

const RATE_LIMITED = () =>
  new Response(
    JSON.stringify({ error: { message: 'Rate limit reached ... Please try again in 8.25s.', code: 'rate_limit_exceeded' } }),
    { status: 429 },
  );
const OK = () =>
  new Response(
    JSON.stringify({ choices: [{ message: { content: 'listo' }, finish_reason: 'stop' }], usage: {} }),
    { status: 200 },
  );

async function adapter(waits: number[]) {
  const { OpenAiCompatibleAdapter } = await import('./openai-compatible.adapter.js');
  return new OpenAiCompatibleAdapter({
    baseUrl: 'https://groq.test/v1',
    apiKey: 'k',
    model: 'm',
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
}

test('un 429 corto se espera y se reintenta una vez, sin caer al respaldo', async () => {
  const fake = scriptedFetch([RATE_LIMITED, OK]);
  try {
    const waits: number[] = [];
    const res = await (await adapter(waits)).complete({ messages: [{ role: 'user', content: 'x' }], tools: [] });
    assert.equal(res.text, 'listo');
    assert.equal(fake.calls(), 2);
    assert.ok(waits[0]! >= 8250 && waits[0]! < 9000, `espero ${waits[0]} ms`);
  } finally {
    fake.restore();
  }
});

test('dos 429 seguidos no esperan para siempre: el segundo pasa al respaldo', async () => {
  const { LlmUnavailableError } = await import('../../domain/ports/llm.port.js');
  const fake = scriptedFetch([RATE_LIMITED, RATE_LIMITED]);
  try {
    const waits: number[] = [];
    await assert.rejects(
      (await adapter(waits)).complete({ messages: [{ role: 'user', content: 'x' }], tools: [] }),
      (err: unknown) => err instanceof LlmUnavailableError,
    );
    assert.equal(waits.length, 1);
  } finally {
    fake.restore();
  }
});

test('un 429 que pide minutos (cuota diaria) no se espera', async () => {
  const fake = scriptedFetch([
    () => new Response(JSON.stringify({ error: { message: 'Please try again in 14m2s.' } }), { status: 429 }),
  ]);
  try {
    const waits: number[] = [];
    await assert.rejects((await adapter(waits)).complete({ messages: [{ role: 'user', content: 'x' }], tools: [] }));
    assert.deepEqual(waits, []);
  } finally {
    fake.restore();
  }
});

// ─── Eval 2 (2026-11-28): qwen mezcla prosa y tool call ─────────────────────

test('un tool call en medio de prosa se toma (literal de qwen2.5-coder:7b)', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  const content =
    'Entendido. Voy a agregar la función `divide(a, b)` en `src/math.js`.\n\n' +
    'Primero, voy a crear la función `divide(a, b)` y los tests.\n\n' +
    '{"name": "write_file", "arguments": {"path": "/workspace/src/math.js", "content": "export function divide(a, b) {\\n  return a / b;\\n}\\n"}}\n\n' +
    'Después corro los tests.';
  const calls = parseTextToolCalls(content, TOOLS);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.name, 'write_file');
  assert.match(String(calls[0]!.arguments.content), /return a \/ b/);
});

test('un bloque de codigo JS con llaves en la prosa no es un tool call', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  const content = 'Voy a crear src/slugify.js:\n\n```javascript\nfunction slugify(texto) {\n  return texto.toLowerCase();\n}\n```';
  assert.deepEqual(parseTextToolCalls(content, TOOLS), []);
});

test('un JSON embebido que nombra una tool inexistente anula todo el mensaje', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  assert.deepEqual(parseTextToolCalls('Ahora: {"name": "rm_everything", "arguments": {}} y listo.', TOOLS), []);
  // Mismo criterio que el camino estricto: uno valido y uno inventado, ninguno.
  const mixed = 'Leo {"name": "read_file", "arguments": {"path": "/a"}} y borro {"name": "rm", "arguments": {}}';
  assert.deepEqual(parseTextToolCalls(mixed, TOOLS), []);
});

test('varios tool calls embebidos salen en orden', async () => {
  const { parseTextToolCalls } = await import('./openai-compatible.adapter.js');
  const content =
    'Primero leo: {"name": "read_file", "arguments": {"path": "/workspace/a.js"}} ' +
    'y despues corro: {"name": "bash", "arguments": {"command": "npm test"}}';
  assert.deepEqual(
    parseTextToolCalls(content, TOOLS).map((c) => c.name),
    ['read_file', 'bash'],
  );
});
