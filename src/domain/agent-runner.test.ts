import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunner, type AgentEvent } from './agent-runner.js';
import {
  LlmToolCallRejectedError,
  type LlmMessage,
  type LlmPort,
  type LlmResponse,
} from './ports/llm.port.js';
import type {
  ExecResult,
  SandboxPort,
  DependencyInstall,
  SeededWorkspace,
  WorkspaceExport,
} from './ports/sandbox.port.js';

/**
 * Tests del loop. Dobles locales a proposito: el dominio no deberia importar
 * nada de las capas de arriba, y eso vale tambien para sus tests.
 */

class ScriptedLlm implements LlmPort {
  readonly modelName = 'scripted';
  calls = 0;
  constructor(private readonly responses: LlmResponse[]) {}
  async complete(): Promise<LlmResponse> {
    return this.responses[this.calls++] ?? tool('echo');
  }
}

class NoopSandbox implements SandboxPort {
  readonly writes: string[] = [];
  async start(): Promise<void> {}
  async exec(): Promise<ExecResult> {
    return { stdout: 'ok', stderr: '', exitCode: 0 };
  }
  async writeFile(path: string): Promise<void> {
    this.writes.push(path);
  }
  async readFile(): Promise<string> {
    return '';
  }
  async seedWorkspace(): Promise<SeededWorkspace> {
    return { files: [] };
  }
  async installDependencies(): Promise<DependencyInstall> {
    return { status: 'skipped', durationMs: 0, offline: true };
  }
  async exportFiles(): Promise<WorkspaceExport> {
    return { files: [], skipped: [], totalBytes: 0, truncated: false, deleted: [] };
  }
  async stop(): Promise<void> {}
}

function tool(command: string, tokens = { input: 10, output: 5 }): LlmResponse {
  return {
    text: null,
    toolCalls: [{ id: 'c1', name: 'bash', arguments: { command } }],
    stopReason: 'tool_calls',
    usage: tokens,
  };
}

function done(text = 'listo', tokens = { input: 10, output: 5 }): LlmResponse {
  return { text, toolCalls: [], stopReason: 'stop', usage: tokens };
}

function collect(): { events: AgentEvent[]; onEvent: (e: AgentEvent) => void } {
  const events: AgentEvent[] = [];
  return { events, onEvent: (e) => events.push(e) };
}

// ─── Presupuesto de tiempo ──────────────────────────────────────────────────

test('corta por reloj de pared antes de gastar otra llamada al proveedor', async () => {
  // Reloj falso: cada consulta avanza 1 minuto. Asi el corte por 10 minutos
  // se prueba en milisegundos y sin timers reales.
  let tick = 0;
  const clock = () => tick++ * 60_000;

  const llm = new ScriptedLlm([]);
  const { events, onEvent } = collect();

  const result = await new AgentRunner(
    llm,
    new NoopSandbox(),
    { maxWallClockMs: 5 * 60_000 },
    clock,
  ).run('tarea', onEvent);

  assert.equal(result.reason, 'budget_exceeded');
  assert.equal(result.budget, 'wall_clock');
  assert.ok(llm.calls < 25, 'deberia cortar mucho antes que por iteraciones');
  assert.deepEqual(events.at(-1), {
    type: 'done',
    reason: 'budget_exceeded',
    budget: 'wall_clock',
  });
});

test('una corrida corta no se ve afectada por el presupuesto de tiempo', async () => {
  const result = await new AgentRunner(
    new ScriptedLlm([done()]),
    new NoopSandbox(),
    { maxWallClockMs: 10 * 60_000 },
    () => 0,
  ).run('tarea', () => {});

  assert.equal(result.reason, 'completed');
});

// ─── Presupuesto de tokens ──────────────────────────────────────────────────

test('corta por tokens acumulados, no por los de una sola llamada', async () => {
  const result = await new AgentRunner(
    new ScriptedLlm([
      tool('a', { input: 300, output: 300 }),
      tool('b', { input: 300, output: 300 }),
      tool('c', { input: 300, output: 300 }),
    ]),
    new NoopSandbox(),
    { maxTokens: 1_500 },
  ).run('tarea', () => {});

  assert.equal(result.reason, 'budget_exceeded');
  assert.equal(result.budget, 'tokens');
  assert.equal(result.iterations, 3, '600 + 600 + 600 = 1800 supera 1500 en la tercera');
});

test('si el agente termina, pasarse de tokens no convierte el exito en falla', async () => {
  const result = await new AgentRunner(
    new ScriptedLlm([done('listo', { input: 5_000, output: 5_000 })]),
    new NoopSandbox(),
    { maxTokens: 100 },
  ).run('tarea', () => {});

  assert.equal(result.reason, 'completed');
});

// ─── Presupuesto de iteraciones ─────────────────────────────────────────────

test('max_iterations sigue cortando y se distingue de budget_exceeded', async () => {
  const result = await new AgentRunner(
    new ScriptedLlm([]), // siempre pide otra tool: nunca termina solo
    new NoopSandbox(),
    { maxIterations: 3 },
  ).run('tarea', () => {});

  assert.equal(result.reason, 'max_iterations');
  assert.equal(result.iterations, 3);
  assert.equal(result.budget, undefined);
});

// ─── Tool calls rechazados por el proveedor (ADR 0015) ──────────────────────

/** Un LLM que tira lo que le toque en el guion: respuesta o error. */
class FlakyLlm implements LlmPort {
  readonly modelName = 'flaky';
  calls = 0;
  seen: LlmMessage[][] = [];
  constructor(private readonly script: Array<LlmResponse | Error>) {}
  async complete(input: { messages: LlmMessage[] }): Promise<LlmResponse> {
    this.seen.push([...input.messages]);
    const next = this.script[this.calls++] ?? done();
    if (next instanceof Error) throw next;
    return next;
  }
}

const REJECTED = () =>
  new LlmToolCallRejectedError("attempted to call tool 'exec' which was not in request.tools");

test('un tool call rechazado se le devuelve al modelo y la corrida sigue', async () => {
  const llm = new FlakyLlm([REJECTED(), tool('ls'), done()]);
  const events: AgentEvent[] = [];

  const result = await new AgentRunner(llm, new NoopSandbox()).run('tarea', (e) => events.push(e));

  assert.equal(result.reason, 'completed');
  assert.equal(llm.calls, 3);
  assert.deepEqual(events[0], {
    type: 'tool_call_rejected',
    reason: "attempted to call tool 'exec' which was not in request.tools",
  });
  // La segunda llamada ya ve el rechazo, con las tools que si existen.
  const feedback = llm.seen[1]!.at(-1)!;
  assert.equal(feedback.role, 'user');
  assert.match(feedback.content ?? '', /exec/);
  assert.match(feedback.content ?? '', /bash, write_file, read_file/);
});

test('un rechazo consume la iteracion: un modelo que insiste no loopea gratis', async () => {
  const llm = new FlakyLlm([REJECTED(), REJECTED(), REJECTED(), REJECTED()]);

  const result = await new AgentRunner(llm, new NoopSandbox(), { maxIterations: 3 }).run(
    'tarea',
    () => {},
  );

  assert.equal(result.reason, 'max_iterations');
  assert.equal(llm.calls, 3);
});

test('el motivo del rechazo se recorta: puede traer la generacion entera', async () => {
  const llm = new FlakyLlm([new LlmToolCallRejectedError('x'.repeat(5_000)), done()]);
  const events: AgentEvent[] = [];

  await new AgentRunner(llm, new NoopSandbox()).run('tarea', (e) => events.push(e));

  const rejected = events.find((e) => e.type === 'tool_call_rejected');
  assert.ok(rejected && rejected.type === 'tool_call_rejected');
  assert.equal(rejected.reason.length, 500);
});

test('cualquier otro error del proveedor sigue siendo fatal', async () => {
  const llm = new FlakyLlm([new Error('502 Bad Gateway')]);

  await assert.rejects(new AgentRunner(llm, new NoopSandbox()).run('tarea', () => {}), /502/);
});

// ─── Barandilla de write_file (spec 006) ────────────────────────────────────

function call(name: string, args: Record<string, unknown>): LlmResponse {
  return {
    text: null,
    toolCalls: [{ id: `c-${name}`, name, arguments: args }],
    stopReason: 'tool_calls',
    usage: { input: 10, output: 5 },
  };
}

function lastToolMessage(transcript: LlmMessage[]): string {
  return transcript.filter((m) => m.role === 'tool').at(-1)?.content ?? '';
}

test('frena write_file sobre un archivo del repo que el agente no leyo', async () => {
  const sandbox = new NoopSandbox();
  const { events, onEvent } = collect();

  const result = await new AgentRunner(
    new ScriptedLlm([call('write_file', { path: '/workspace/package.json', content: '{}' }), done()]),
    sandbox,
  ).run('tarea', onEvent, { seededFiles: ['package.json'] });

  assert.deepEqual(sandbox.writes, [], 'no se escribio nada');
  assert.match(lastToolMessage(result.transcript), /ya existe en el repo y no lo leiste/);
  assert.ok(events.some((e) => e.type === 'write_blocked' && e.path === 'package.json'));
  assert.equal(result.reason, 'completed', 'el freno no mata la corrida');
});

test('despues de leerlo, el agente puede reescribir el archivo', async () => {
  const sandbox = new NoopSandbox();
  const { onEvent } = collect();

  await new AgentRunner(
    new ScriptedLlm([
      call('read_file', { path: 'package.json' }),
      call('write_file', { path: '/workspace/package.json', content: '{}' }),
      done(),
    ]),
    sandbox,
  ).run('tarea', onEvent, { seededFiles: ['package.json'] });

  assert.deepEqual(sandbox.writes, ['/workspace/package.json']);
});

test('reconoce el mismo archivo escrito con ./ o con ruta absoluta', async () => {
  const sandbox = new NoopSandbox();
  const { onEvent } = collect();

  await new AgentRunner(
    new ScriptedLlm([call('write_file', { path: './src/../package.json', content: '{}' }), done()]),
    sandbox,
  ).run('tarea', onEvent, { seededFiles: ['package.json'] });

  assert.deepEqual(sandbox.writes, [], 'la ruta rara no saltea la barandilla');
});

test('los archivos nuevos se escriben sin leer nada', async () => {
  const sandbox = new NoopSandbox();
  const { onEvent } = collect();

  await new AgentRunner(
    new ScriptedLlm([call('write_file', { path: '/workspace/src/nuevo.js', content: 'x' }), done()]),
    sandbox,
  ).run('tarea', onEvent, { seededFiles: ['package.json'] });

  assert.deepEqual(sandbox.writes, ['/workspace/src/nuevo.js']);
});

test('sin siembra no hay barandilla: es el comportamiento de antes', async () => {
  const sandbox = new NoopSandbox();
  const { onEvent } = collect();

  await new AgentRunner(
    new ScriptedLlm([call('write_file', { path: '/workspace/package.json', content: '{}' }), done()]),
    sandbox,
  ).run('tarea', onEvent);

  assert.deepEqual(sandbox.writes, ['/workspace/package.json']);
});
