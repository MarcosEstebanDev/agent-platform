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
  async exec(_command?: string): Promise<ExecResult> {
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
    role: 'developer',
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

// ─── Roles (fase 4a, ADR 0022) ──────────────────────────────────────────────

import { REVIEWER } from './roles.js';

function roleCall(name: string, args: Record<string, unknown> = {}): LlmResponse {
  return {
    text: null,
    toolCalls: [{ id: `c-${name}`, name, arguments: args }],
    stopReason: 'tool_calls',
    usage: { input: 10, output: 5 },
  };
}

/** Un sandbox que anota cada comando y contesta lo que el test quiere. */
class RecordingSandbox extends NoopSandbox {
  readonly commands: string[] = [];
  constructor(private readonly answer: (cmd: string) => ExecResult = () => ({ stdout: 'ok', stderr: '', exitCode: 0 })) {
    super();
  }
  override async exec(command: string): Promise<ExecResult> {
    this.commands.push(command);
    return this.answer(command);
  }
}

test('el Reviewer no recibe bash ni write_file: no puede escribir', async () => {
  const offered: string[][] = [];
  const llm: LlmPort = {
    modelName: 'spy',
    async complete({ tools }) {
      offered.push(tools.map((t) => t.name));
      return roleCall('submit_review', { verdict: 'approve', summary: 'bien' });
    },
  };
  await new AgentRunner(llm, new NoopSandbox()).run('revisa', () => {}, { role: REVIEWER });

  assert.deepEqual(offered[0], ['read_file', 'show_diff', 'run_tests', 'submit_review']);
});

test('submit_review cierra el turno y devuelve el veredicto como salida', async () => {
  const llm = new ScriptedLlm([
    roleCall('run_tests'),
    roleCall('submit_review', { verdict: 'request_changes', summary: 's', comments: [{ comment: 'c' }] }),
    tool('no deberia llegar'),
  ]);
  const { events, onEvent } = collect();

  const r = await new AgentRunner(llm, new RecordingSandbox()).run('revisa', onEvent, { role: REVIEWER });

  assert.equal(r.reason, 'completed');
  assert.equal(r.iterations, 2);
  assert.deepEqual(r.output, { verdict: 'request_changes', summary: 's', comments: [{ comment: 'c' }] });
  assert.equal(llm.calls, 2);
  assert.equal(events.at(-1)?.type, 'done');
});

test('si el Reviewer termina sin submit_review, se le pide una vez y la salida queda null', async () => {
  const llm = new ScriptedLlm([done('me parece bien'), done('ya te dije que me parece bien')]);
  const { events, onEvent } = collect();

  const r = await new AgentRunner(llm, new NoopSandbox()).run('revisa', onEvent, { role: REVIEWER });

  assert.equal(r.reason, 'completed');
  assert.equal(r.output, null);
  assert.equal(llm.calls, 2, 'un solo aviso, no un loop');
  assert.deepEqual(
    events.filter((e) => e.type === 'finish_nudged'),
    [{ type: 'finish_nudged', tool: 'submit_review' }],
  );
  assert.match(String(r.transcript.at(-2)?.content), /Terminaste sin llamar a submit_review/);
});

test('el aviso funciona: el Reviewer que escribio en prosa entrega su veredicto', async () => {
  // Como en el eval 2 (2026-11-30): gpt-oss escribe la revision y no la entrega.
  const llm = new ScriptedLlm([
    done('**Problemas detectados**\n1. Usa require en un proyecto ESM'),
    roleCall('submit_review', { verdict: 'request_changes', summary: 's', comments: [{ comment: 'usar import' }] }),
  ]);

  const r = await new AgentRunner(llm, new NoopSandbox()).run('revisa', () => {}, { role: REVIEWER });

  assert.deepEqual(r.output, { verdict: 'request_changes', summary: 's', comments: [{ comment: 'usar import' }] });
});

test('sin presupuesto para el aviso, el turno termina como estaba', async () => {
  const llm = new ScriptedLlm([done('me parece bien')]);

  const r = await new AgentRunner(llm, new NoopSandbox(), { maxIterations: 1 }).run('revisa', () => {}, {
    role: REVIEWER,
  });

  assert.equal(r.reason, 'completed', 'el aviso no convierte un turno terminado en uno cortado');
  assert.equal(llm.calls, 1);
});

test('el Developer no tiene tool de cierre: terminar con texto no dispara el aviso', async () => {
  const llm = new ScriptedLlm([done('listo')]);
  const { events, onEvent } = collect();

  await new AgentRunner(llm, new NoopSandbox()).run('hace algo', onEvent);

  assert.equal(llm.calls, 1);
  assert.ok(!events.some((e) => e.type === 'finish_nudged'));
});

test('un Reviewer que igual pide bash no lo ejecuta', async () => {
  const sandbox = new RecordingSandbox();
  const llm = new ScriptedLlm([tool('rm -rf /workspace'), roleCall('submit_review', { verdict: 'approve', summary: 'x' })]);
  const { events, onEvent } = collect();

  await new AgentRunner(llm, sandbox).run('revisa', onEvent, { role: REVIEWER });

  assert.deepEqual(sandbox.commands, []);
  const result = events.find((e) => e.type === 'tool_result');
  assert.ok(result && result.type === 'tool_result' && !result.ok);
  assert.match(result.preview, /no esta disponible para el rol reviewer/);
});

test('show_diff compara contra la copia original, con la ruta entre comillas', async () => {
  const sandbox = new RecordingSandbox(() => ({ stdout: '+nueva linea', stderr: '', exitCode: 1 }));
  const llm = new ScriptedLlm([
    roleCall('show_diff', { path: "/workspace/src/it's.js" }),
    roleCall('submit_review', { verdict: 'approve', summary: 'x' }),
  ]);
  const { events, onEvent } = collect();

  await new AgentRunner(llm, sandbox).run('revisa', onEvent, { role: REVIEWER });

  assert.equal(
    sandbox.commands[0],
    String.raw`diff -uN -- '/opt/.seed-original/src/it'\''s.js' '/workspace/src/it'\''s.js'`,
  );
  const result = events.find((e) => e.type === 'tool_result');
  assert.ok(result && result.type === 'tool_result' && result.ok, 'diff sale 1 con diferencias y no es error');
});

test('show_diff no sale del workspace', async () => {
  const sandbox = new RecordingSandbox();
  const llm = new ScriptedLlm([
    roleCall('show_diff', { path: '/etc/passwd' }),
    roleCall('submit_review', { verdict: 'approve', summary: 'x' }),
  ]);
  await new AgentRunner(llm, sandbox).run('revisa', () => {}, { role: REVIEWER });
  assert.deepEqual(sandbox.commands, []);
});

test('un veredicto escrito como texto JSON se toma como salida del Reviewer', async () => {
  // Literal del eval real (gpt-oss-120b, 2026-11-28).
  const text = '{\n  "comments": [],\n  "summary": "All requirements are met and tests pass.",\n  "verdict": "approve"\n}';
  const r = await new AgentRunner(new ScriptedLlm([done(text)]), new NoopSandbox()).run('revisa', () => {}, {
    role: REVIEWER,
  });
  assert.deepEqual(r.output, { comments: [], summary: 'All requirements are met and tests pass.', verdict: 'approve' });
});

test('texto que solo menciona JSON no es una salida', async () => {
  const { jsonObjectIn } = await import('./agent-runner.js');
  assert.equal(jsonObjectIn('Mi veredicto: {"verdict": "approve"}'), null);
  assert.deepEqual(jsonObjectIn('```json\n{"verdict": "approve"}\n```'), { verdict: 'approve' });
  assert.equal(jsonObjectIn('[1, 2]'), null);
});

// ─── QA (fase 4b, ADR 0026) ─────────────────────────────────────────────────

import { isUnder } from './agent-runner.js';
import { QA } from './roles.js';

test('QA recibe read_file, write_file y submit_qa: sin bash ni run_tests', async () => {
  const offered: string[][] = [];
  const llm: LlmPort = {
    modelName: 'spy',
    async complete({ tools }) {
      offered.push(tools.map((t) => t.name));
      return roleCall('submit_qa', { summary: 'cubre todo' });
    },
  };
  const r = await new AgentRunner(llm, new NoopSandbox()).run('tarea', () => {}, { role: QA });

  assert.deepEqual(offered[0], ['read_file', 'write_file', 'submit_qa']);
  assert.deepEqual(r.output, { summary: 'cubre todo' });
});

test('QA solo escribe dentro de su directorio, ni con ..', async () => {
  const sandbox = new NoopSandbox();
  const result = await new AgentRunner(
    new ScriptedLlm([
      roleCall('write_file', { path: '/workspace/src/clamp.js', content: 'trampa' }),
      roleCall('write_file', { path: '/workspace/.qa-acceptance/../src/clamp.js', content: 'trampa' }),
      roleCall('write_file', { path: '/workspace/.qa-acceptance/clamp.test.mjs', content: 'test' }),
      roleCall('submit_qa', { summary: 'ok' }),
    ]),
    sandbox,
  ).run('tarea', () => {}, { role: QA, seededFiles: ['src/clamp.js'] });

  assert.deepEqual(sandbox.writes, ['/workspace/.qa-acceptance/clamp.test.mjs']);
  const errors = result.transcript.filter((m) => m.role === 'tool' && /solo puede escribir dentro/.test(String(m.content)));
  assert.equal(errors.length, 2);
});

test('isUnder normaliza la ruta antes de comparar', () => {
  const root = '/workspace/.qa-acceptance';
  assert.equal(isUnder('/workspace/.qa-acceptance/a.test.mjs', root), true);
  assert.equal(isUnder('/workspace/.qa-acceptance/sub/./b.test.mjs', root), true);
  assert.equal(isUnder('/workspace/.qa-acceptance/../src/x.js', root), false);
  assert.equal(isUnder('/workspace/.qa-acceptance', root), false, 'el directorio mismo no es un archivo');
  assert.equal(isUnder('/workspace/.qa-acceptance-trampa/x.js', root), false);
  assert.equal(isUnder('.qa-acceptance/a.test.mjs', root), false, 'relativa no vale');
});

// ─── ADR 0030: techos de salida y el turno mudo ─────────────────────────────

import { clipMiddle, SILENCE_NUDGE } from './agent-runner.js';

const silent: LlmResponse = { text: null, toolCalls: [], stopReason: 'stop', usage: { input: 5, output: 1 } };

test('un Developer que termina mudo recibe UN aviso y sigue trabajando', async () => {
  const sandbox = new RecordingSandbox();
  const { events, onEvent } = collect();
  const result = await new AgentRunner(
    new ScriptedLlm([silent, roleCall('bash', { command: 'npm test' }), done('listo, tests en verde')]),
    sandbox,
  ).run('tarea', onEvent);

  assert.equal(events.filter((e) => e.type === 'silence_nudged').length, 1);
  assert.ok(result.transcript.some((m) => m.role === 'user' && m.content === SILENCE_NUDGE));
  assert.deepEqual(sandbox.commands, ['npm test'], 'después del aviso hizo el trabajo');
});

test('si insiste en el silencio, el aviso no se repite: termina', async () => {
  const { events, onEvent } = collect();
  const result = await new AgentRunner(new ScriptedLlm([silent, silent]), new NoopSandbox()).run('tarea', onEvent);
  assert.equal(result.reason, 'completed');
  assert.equal(events.filter((e) => e.type === 'silence_nudged').length, 1);
});

test('la salida de bash tiene techo y conserva las dos puntas', async () => {
  const huge = `PRINCIPIO\n${'x'.repeat(50_000)}\nFINAL`;
  const sandbox = new RecordingSandbox(() => ({ stdout: huge, stderr: '', exitCode: 0 }));
  const result = await new AgentRunner(new ScriptedLlm([roleCall('bash', { command: 'ls -R' }), done()]), sandbox).run('tarea', () => {});
  const out = String(result.transcript.find((m) => m.role === 'tool')?.content ?? '');
  assert.ok(out.length < 9_000, `quedó en ${out.length}`);
  assert.match(out, /PRINCIPIO/);
  assert.match(out, /FINAL/);
  assert.match(out, /caracteres cortados/);
});

test('read_file corta un archivo enorme y avisa que no se reescriba entero', async () => {
  class BigFile extends NoopSandbox {
    override async readFile(): Promise<string> {
      return 'a'.repeat(100_000);
    }
  }
  const result = await new AgentRunner(
    new ScriptedLlm([roleCall('read_file', { path: '/workspace/package-lock.json' }), done()]),
    new BigFile(),
  ).run('tarea', () => {});
  const out = String(result.transcript.find((m) => m.role === 'tool')?.content ?? '');
  assert.ok(out.length < 41_000);
  assert.match(out, /No lo reescribas entero/);
});

test('clipMiddle no toca lo que entra', () => {
  assert.equal(clipMiddle('corto', 100), 'corto');
});
