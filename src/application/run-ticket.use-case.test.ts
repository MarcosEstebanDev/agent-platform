import test from 'node:test';
import assert from 'node:assert/strict';
import type { LlmPort, LlmResponse } from '../domain/ports/llm.port.js';
import { VcsError } from '../domain/ports/vcs.port.js';
import {
  deliveryFor,
  FakeLlm,
  FakeSandbox,
  FakeSandboxFactory,
  FakeTicketRepository,
  FakeVcs,
  textResponse,
  toolResponse,
} from './fakes.js';
import { RunTicketUseCase } from './run-ticket.use-case.js';

/**
 * Estos tests corren sin base de datos, sin Docker y sin LLM.
 *
 * Ese es el retorno concreto de la arquitectura hexagonal: la logica de
 * orquestacion -la parte que puede corromper estado- se verifica en
 * milisegundos, contra dobles de prueba.
 */

function build(
  scripted: Array<LlmResponse | Error>,
  prepare?: (sandbox: FakeSandbox) => void,
) {
  const tickets = new FakeTicketRepository();
  const llm = new FakeLlm(scripted);
  const sandboxes = new FakeSandboxFactory(prepare);
  const vcs = new FakeVcs();
  return {
    tickets,
    llm,
    sandboxes,
    vcs,
    useCase: new RunTicketUseCase(tickets, llm, sandboxes, deliveryFor(tickets, vcs)),
  };
}

// ─── Ciclo de vida ──────────────────────────────────────────────────────────

test('camino feliz: BACKLOG termina en PR_OPEN pasando por ASSIGNED', async () => {
  const { tickets, useCase } = build([toolResponse('echo hola'), textResponse('listo')]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.status, 'PR_OPEN');
  assert.equal(result.summary.outcome, 'completed');
});

test('persiste la traza completa, en orden y sin huecos', async () => {
  const { tickets, useCase } = build([toolResponse('echo hola'), textResponse('listo')]);
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  const seqs = tickets.events.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs.keys()], 'los seq deben ser 0,1,2,... sin saltos');

  const tipos = tickets.events.map((e) => e.event.type);
  assert.ok(tipos.includes('tool_call'));
  assert.ok(tipos.includes('tool_result'));

  // La traza mezcla dos emisores: el agente termina con 'done', y despues el
  // orquestador anota que rescato del sandbox. Por eso 'done' es el ultimo
  // evento DEL AGENTE, no el ultimo de la traza.
  assert.equal(tipos.at(-1), 'artifact', 'el rescate se anota despues del done');
  assert.equal(tipos.at(-2), 'done');
});

test('cierra la corrida con el resumen', async () => {
  const { tickets, useCase } = build([textResponse('listo')]);
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  assert.equal(tickets.finished.length, 1);
  assert.equal(tickets.finished[0]!.summary.outcome, 'completed');
});

test('ticket inexistente devuelve not_found sin tocar el sandbox', async () => {
  const { sandboxes, useCase } = build([]);

  const result = await useCase.execute('NO-EXISTE');

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'not_found');
  assert.equal(sandboxes.created.length, 0, 'no deberia levantar un container');
});

test('un ticket en DONE no se puede reejecutar', async () => {
  const { tickets, sandboxes, useCase } = build([]);
  tickets.seed('DONE');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'invalid_status');
  assert.equal(sandboxes.created.length, 0);
});

// ─── Fallas ─────────────────────────────────────────────────────────────────

test('si el LLM explota, el ticket termina en FAILED y no colgado', async () => {
  const { tickets, useCase } = build([new Error('502 del proveedor')]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.status, 'FAILED');
  assert.equal(result.summary.outcome, 'error');
  assert.match(result.summary.error ?? '', /502/);
});

test('el sandbox se destruye SIEMPRE, tambien cuando la corrida falla', async () => {
  const { tickets, sandboxes, useCase } = build([new Error('boom')]);
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  assert.equal(sandboxes.created.length, 1);
  assert.equal(sandboxes.created[0]!.stopped, 1, 'container huerfano = RAM perdida');
});

test('cada corrida usa un sandbox nuevo: un ticket no ve los archivos de otro', async () => {
  const { tickets, sandboxes, useCase } = build([textResponse('a'), textResponse('b')]);
  tickets.seed('BACKLOG', 'T-1');
  tickets.seed('BACKLOG', 'T-2');

  await useCase.execute('T-1');
  await useCase.execute('T-2');

  assert.equal(sandboxes.created.length, 2);
  assert.notEqual(sandboxes.created[0], sandboxes.created[1]);
});

test('si otro worker se adelanta, devuelve already_taken sin ejecutar nada', async () => {
  const { tickets, sandboxes, useCase } = build([]);
  tickets.seed('ASSIGNED');

  // Simula la carrera: el compare-and-set del claim no encuentra el estado esperado.
  const original = tickets.transition.bind(tickets);
  tickets.transition = async (id, from, to) =>
    from === 'ASSIGNED' && to === 'IN_PROGRESS' ? null : original(id, from, to);

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'already_taken');
  assert.equal(sandboxes.created.length, 0);
});

test('un fallo al persistir un evento no mata la corrida', async () => {
  const { tickets, useCase } = build([textResponse('listo')]);
  tickets.seed('BACKLOG');
  tickets.appendEvent = async () => {
    throw new Error('base caida');
  };

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.status, 'PR_OPEN', 'el log es best-effort, no bloqueante');
});

// ─── Fase 1b: latido y presupuestos ─────────────────────────────────────────

/** LLM que tarda, para que el intervalo de latido tenga tiempo de disparar. */
class SlowLlm implements LlmPort {
  readonly modelName = 'slow-model';
  constructor(private readonly delayMs: number) {}
  async complete(): Promise<LlmResponse> {
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return textResponse('listo');
  }
}

test('reporta latido mientras la corrida esta en curso', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  const useCase = new RunTicketUseCase(
    tickets,
    new SlowLlm(60),
    new FakeSandboxFactory(),
    deliveryFor(tickets),
    {},
    5, // heartbeat cada 5 ms
  );

  await useCase.execute('T-1');

  assert.ok(
    tickets.heartbeats.length >= 1,
    'sin latido el reaper mataria una corrida viva',
  );
});

test('el latido se corta al terminar: no sigue latiendo una corrida cerrada', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  const useCase = new RunTicketUseCase(
    tickets,
    new FakeLlm([textResponse('listo')]),
    new FakeSandboxFactory(),
    deliveryFor(tickets),
    {},
    5,
  );

  await useCase.execute('T-1');
  const alTerminar = tickets.heartbeats.length;
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(tickets.heartbeats.length, alTerminar, 'el intervalo quedo vivo');
});

test('agotar el presupuesto de tokens deja el ticket en FAILED con el motivo', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  const useCase = new RunTicketUseCase(
    tickets,
    // Una sola iteracion que consume mas que todo el presupuesto.
    new FakeLlm([toolResponse('echo', { input: 60_000, output: 60_000 })]),
    new FakeSandboxFactory(),
    deliveryFor(tickets),
    { maxTokens: 100_000 },
  );

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.status, 'FAILED');
  assert.equal(result.summary.outcome, 'budget_exceeded');
  assert.match(result.summary.error ?? '', /tokens/);
});

test('el arranque del sandbox descuenta del presupuesto de tiempo', async () => {
  // Sandbox que tarda en levantar mas que todo el presupuesto. Si el reloj
  // arrancara dentro del loop, esta corrida terminaria bien y el techo de
  // tiempo seria una promesa vacia.
  class SandboxLento extends FakeSandbox {
    override async start(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 120));
      await super.start();
    }
  }
  const lentos = new FakeSandboxFactory();
  lentos.create = () => {
    const s = new SandboxLento();
    lentos.created.push(s);
    return s;
  };

  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  const useCase = new RunTicketUseCase(
    tickets,
    new FakeLlm([textResponse('listo')]),
    lentos,
    deliveryFor(tickets),
    { maxWallClockMs: 50 },
  );

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.summary.outcome, 'budget_exceeded');
  assert.match(result.summary.error ?? '', /wall_clock/);
});

test('el ultimo evento persistido dice por que se corto', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  const useCase = new RunTicketUseCase(
    tickets,
    new FakeLlm([toolResponse('echo', { input: 60_000, output: 60_000 })]),
    new FakeSandboxFactory(),
    deliveryFor(tickets),
    { maxTokens: 100_000 },
  );

  await useCase.execute('T-1');

  const done = tickets.events.map((e) => e.event).findLast((e) => e.type === 'done');
  assert.ok(done, 'la traza tiene que decir por que se corto');
  if (done.type !== 'done') return;
  assert.equal(done.reason, 'budget_exceeded');
  assert.equal(done.budget, 'tokens');
});

// ─── Rescate del trabajo ────────────────────────────────────────────────────
//
// `stop()` es irreversible: lo que el agente escribio solo existe dentro del
// container. Si no se saca antes de apagarlo, no hay nada que poner en un PR.

test('extrae el trabajo ANTES de destruir el sandbox', async () => {
  const { tickets, sandboxes, useCase } = build(
    [textResponse('listo')],
    (sandbox) => {
      sandbox.files = [{ path: 'sum.mjs', content: 'export const sum = 1;', bytes: 21 }];
    },
  );
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  const sandbox = sandboxes.created[0]!;
  assert.equal(sandbox.stopped, 1, 'el sandbox igual se destruye');
  // Lo que se verifica no es que ambos hayan pasado, sino el ORDEN: si el
  // rescate ocurriera despues del stop(), el workspace ya no existiria.
  assert.equal(sandbox.stoppedAtExport, 0, 'se exporto con el sandbox todavia vivo');
});

test('persiste lo que el agente dejo en el workspace', async () => {
  const { tickets, useCase } = build([textResponse('listo')], (sandbox) => {
    sandbox.files = [
      { path: 'sum.mjs', content: 'export const sum = (a, b) => a + b;', bytes: 34 },
      { path: 'sum.test.mjs', content: 'import { sum }', bytes: 14 },
    ];
  });
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.artifact.files, 2);
  assert.equal(result.artifact.bytes, 48);

  const guardado = await tickets.getRunArtifact(result.runId);
  assert.ok(guardado, 'el artefacto tiene que sobrevivir a la corrida');
  assert.deepEqual(
    guardado.files.map((f) => f.path),
    ['sum.mjs', 'sum.test.mjs'],
  );
});

test('el rescate queda en la traza, para explicar un PR vacio', async () => {
  const { tickets, useCase } = build([textResponse('listo')], (sandbox) => {
    sandbox.files = [{ path: 'a.txt', content: 'hola', bytes: 4 }];
  });
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  const evento = tickets.events.map((e) => e.event).findLast((e) => e.type === 'artifact');
  assert.ok(evento);
  if (evento.type !== 'artifact') return;
  assert.equal(evento.files, 1);
  assert.equal(evento.bytes, 4);
});

test('los borrados del agente se persisten, cuentan en la traza y llegan al commit', async () => {
  const { tickets, vcs, useCase } = build([textResponse('listo')], (sandbox) => {
    sandbox.files = [];
    sandbox.deleted = ['src/legacy.js'];
  });
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.artifact.deleted, 1);
  assert.deepEqual((await tickets.getRunArtifact(result.runId))?.deleted, ['src/legacy.js']);
  const evento = tickets.events.map((e) => e.event).findLast((e) => e.type === 'artifact');
  assert.ok(evento && evento.type === 'artifact');
  assert.equal(evento.deleted, 1);
  assert.equal(result.delivery?.ok, true, 'solo borrar tambien abre PR');
  assert.deepEqual([...vcs.branches.values()][0]![0]!.deletions, ['src/legacy.js']);
});

test('un rescate fallido NO convierte una corrida exitosa en falla', async () => {
  const { tickets, useCase } = build([textResponse('listo')], (sandbox) => {
    sandbox.exportFails = new Error('docker exec murio');
  });
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');
  assert.equal(result.ok, true);
  if (!result.ok) return;

  // El agente resolvio la tarea: que falle sacar los archivos no invalida
  // lo que hizo, y la corrida cierra como completada.
  assert.equal(result.summary.outcome, 'completed');
  // Pero sin artefacto no hay PR posible, y eso lo decide el flujo del PR,
  // no el rescate (ADR 0010): el ticket termina en FAILED con el motivo.
  assert.equal(result.ticket.status, 'FAILED');
  assert.match(result.ticket.statusReason ?? '', /artefacto/i);
  // Pero tampoco se calla: un PR vacio sin explicacion es peor que uno que
  // dice por que esta vacio.
  assert.match(result.artifact.error ?? '', /docker exec murio/);
});

test('un rescate fallido queda registrado en la traza', async () => {
  const { tickets, useCase } = build([textResponse('listo')], (sandbox) => {
    sandbox.exportFails = new Error('sin espacio');
  });
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  const evento = tickets.events.map((e) => e.event).findLast((e) => e.type === 'artifact');
  assert.ok(evento);
  if (evento.type !== 'artifact') return;
  assert.match(evento.error ?? '', /sin espacio/);
});

test('si el sandbox nunca arranco, no se intenta rescatar nada', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  const sandboxes = new FakeSandboxFactory();
  // Un sandbox que no levanta: el error real es ese, y no debe quedar tapado
  // por un "el sandbox no esta iniciado" que vendria del rescate.
  sandboxes.create = () => {
    const sandbox = new FakeSandbox();
    sandbox.start = () => Promise.reject(new Error('Docker no responde'));
    sandboxes.created.push(sandbox);
    return sandbox;
  };

  const result = await new RunTicketUseCase(
    tickets,
    new FakeLlm([textResponse('listo')]),
    sandboxes,
    deliveryFor(tickets),
  ).execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.summary.outcome, 'error');
  assert.match(result.summary.error ?? '', /Docker no responde/);
  assert.equal(sandboxes.created[0]!.filesAtExport, null, 'no se intento exportar');
});

test('el sandbox se crea con el id de la corrida', async () => {
  const { tickets, sandboxes, useCase } = build([textResponse('listo')]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');
  assert.equal(result.ok, true);
  if (!result.ok) return;

  // Sin esta identidad, un container que sobrevive a su worker es
  // indistinguible de uno que esta trabajando.
  assert.equal(sandboxes.contexts[0]!.runId, result.runId);
});

// ─── Entrega: del agente al PR (fases 2 y 3) ────────────────────────────────

test('una corrida completada termina en PR_OPEN, nunca en DONE', async () => {
  // ADR 0007: el agente no da el veredicto. DONE lo deciden los checks.
  const { tickets, vcs, useCase } = build([textResponse('listo')]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.status, 'PR_OPEN');
  assert.equal(vcs.pullRequests.length, 1);
  assert.ok(vcs.branches.has('feature/TICKET-T-1'));
});

test('una corrida que no termina no abre PR', async () => {
  const { tickets, vcs, useCase } = build([new Error('LLM caido')]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.status, 'FAILED');
  assert.equal(vcs.branches.size, 0);
});

test('repo inaccesible: FAILED antes de gastar tokens', async () => {
  const { tickets, llm, sandboxes, vcs, useCase } = build([textResponse('listo')]);
  tickets.seed('BACKLOG');
  vcs.failAccess = new VcsError('not_found', 'No existe marcos/sandbox o el token no lo ve');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'delivery_unavailable');
  assert.equal(llm.calls, 0, 'ni un token');
  assert.equal(sandboxes.created.length, 0, 'ni un container');
  const ticket = await tickets.findById('T-1');
  assert.equal(ticket?.status, 'FAILED');
  assert.match(ticket?.statusReason ?? '', /No existe marcos\/sandbox/);
});

test('el feedback de los checks fallidos llega al task del reintento', async () => {
  const seen: string[] = [];
  const tickets = new FakeTicketRepository();
  const llm: LlmPort = {
    modelName: 'spy',
    async complete(messages) {
      seen.push(JSON.stringify(messages));
      return textResponse('listo');
    },
  };
  tickets.seed('ASSIGNED', 'T-1', {
    gateFeedback: 'Intento anterior (PR #42) falló:\n  ✗ test — Expected 401',
  });

  await new RunTicketUseCase(
    tickets,
    llm,
    new FakeSandboxFactory(),
    deliveryFor(tickets),
  ).execute('T-1');

  assert.match(seen[0] ?? '', /hacer algo/, 'el task original sigue');
  assert.match(seen[0] ?? '', /Intento anterior \(PR #42\)/);
});

test('el ciclo de correccion suma un commit a la misma rama y reusa el PR', async () => {
  const { tickets, vcs, useCase } = build([textResponse('listo'), textResponse('listo')]);
  tickets.seed('BACKLOG');
  await useCase.execute('T-1');

  // Lo que hace EvaluateGatesUseCase cuando CI da rojo.
  await tickets.transition('T-1', 'PR_OPEN', 'CHECKS_RUNNING');
  await tickets.transition('T-1', 'CHECKS_RUNNING', 'CHANGES_REQUESTED');
  await tickets.transition('T-1', 'CHANGES_REQUESTED', 'ASSIGNED');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.status, 'PR_OPEN');
  assert.equal(vcs.branches.get('feature/TICKET-T-1')!.length, 2, 'dos commits, una rama');
  assert.equal(vcs.pullRequests.length, 1, 'el mismo PR');
});

// ─── Motivo del FAILED (statusReason) ───────────────────────────────────────

test('una corrida con error deja run_error como motivo', async () => {
  const { tickets, useCase } = build([new Error('Groq 400 tool_use_failed')]);
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  const ticket = await tickets.findById('T-1');
  assert.equal(ticket?.status, 'FAILED');
  assert.match(ticket?.statusReason ?? '', /^run_error: Groq 400/);
});

test('el motivo de un rechazo anterior de CI no sobrevive a una corrida que falla', async () => {
  const { tickets, useCase } = build([new Error('LLM caido')]);
  tickets.seed('ASSIGNED', 'T-1', {
    gateAttempts: 1,
    gateFeedback: 'Intento anterior (PR #2) falló',
    statusReason: 'checks_failed',
  });

  await useCase.execute('T-1');

  const ticket = await tickets.findById('T-1');
  assert.equal(ticket?.status, 'FAILED');
  assert.doesNotMatch(ticket?.statusReason ?? '', /checks_failed/);
  assert.match(ticket?.statusReason ?? '', /^run_error: LLM caido/);
});

test('cortar por presupuesto deja el presupuesto como motivo', async () => {
  const tickets = new FakeTicketRepository();
  tickets.seed('BACKLOG');
  const useCase = new RunTicketUseCase(
    tickets,
    new FakeLlm([toolResponse('echo', { input: 60_000, output: 60_000 })]),
    new FakeSandboxFactory(),
    deliveryFor(tickets),
    { maxTokens: 100_000 },
  );

  await useCase.execute('T-1');

  assert.equal((await tickets.findById('T-1'))?.statusReason, 'presupuesto agotado: tokens');
});

// ─── El agente ve el repo (spec 006) ────────────────────────────────────────

test('siembra el sandbox con el repo desde la base antes de arrancar al agente', async () => {
  const { tickets, vcs, sandboxes, useCase } = build([textResponse('listo')], (s) => {
    s.seededFiles = ['package.json', 'src/sum.js'];
  });
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  assert.deepEqual(vcs.snapshots, ['main']);
  assert.equal(sandboxes.created[0]!.seeds.length, 1);
  const seeded = tickets.events.find((e) => e.event.type === 'workspace_seeded');
  assert.deepEqual(seeded?.event, { type: 'workspace_seeded', ref: 'main', files: 2 });
  assert.equal(tickets.events[0]?.event.type, 'workspace_seeded', 'es lo primero de la traza');
});

test('el task le muestra al agente el arbol del repo', async () => {
  const seen: string[] = [];
  const tickets = new FakeTicketRepository();
  const llm: LlmPort = {
    modelName: 'spy',
    async complete(messages) {
      seen.push(JSON.stringify(messages));
      return textResponse('listo');
    },
  };
  tickets.seed('BACKLOG');

  await new RunTicketUseCase(
    tickets,
    llm,
    new FakeSandboxFactory((s) => (s.seededFiles = ['package.json'])),
    deliveryFor(tickets),
  ).execute('T-1');

  assert.match(seen[0] ?? '', /marcos\/sandbox en main/);
  assert.match(seen[0] ?? '', /- package\.json/);
});

test('en el reintento por gates se siembra desde la rama del ticket', async () => {
  const { tickets, vcs, useCase } = build([textResponse('listo'), textResponse('listo')]);
  tickets.seed('BACKLOG');
  await useCase.execute('T-1');

  await tickets.transition('T-1', 'PR_OPEN', 'CHECKS_RUNNING');
  await tickets.transition('T-1', 'CHECKS_RUNNING', 'CHANGES_REQUESTED');
  await tickets.transition('T-1', 'CHANGES_REQUESTED', 'ASSIGNED');
  await useCase.execute('T-1');

  assert.deepEqual(vcs.snapshots, ['main', 'feature/TICKET-T-1']);
});

test('si no se puede bajar el repo, la corrida falla sin llamar al LLM', async () => {
  const { tickets, vcs, llm, sandboxes, useCase } = build([textResponse('listo')]);
  vcs.failSnapshot = new VcsError('too_large', 'pesa mas de 20 MB');
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.status, 'FAILED');
  assert.equal(llm.calls, 0, 'trabajar sobre un workspace vacio es el bug');
  const failed = await tickets.findById('T-1');
  assert.match(failed?.statusReason ?? '', /run_error: No se pudo bajar el repo en main/);
  assert.equal(sandboxes.created[0]!.stopped, 1, 'el sandbox se destruye igual');
});

// ─── Dependencias sin red (ADR 0020) ────────────────────────────────────────

test('instala dependencias despues de sembrar y antes de que el agente ejecute nada', async () => {
  const { tickets, sandboxes, useCase } = build([textResponse('listo')], (s) => {
    s.install = { status: 'installed', durationMs: 4200, offline: true };
  });
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  const sandbox = sandboxes.created[0]!;
  assert.equal(sandbox.installs, 1);
  assert.equal(sandbox.commandsAtInstall, 0, 'ningun comando del agente antes del install');
  const tipos = tickets.events.map((e) => e.event.type);
  assert.deepEqual(tipos.slice(0, 2), ['workspace_seeded', 'dependencies_installed']);
  const evento = tickets.events.find((e) => e.event.type === 'dependencies_installed')?.event;
  assert.deepEqual(evento, {
    type: 'dependencies_installed',
    status: 'installed',
    durationMs: 4200,
    offline: true,
  });
});

test('el agente se entera de que ya tiene dependencias y no tiene red', async () => {
  const seen: string[] = [];
  const tickets = new FakeTicketRepository();
  const llm: LlmPort = {
    modelName: 'spy',
    async complete(messages) {
      seen.push(JSON.stringify(messages));
      return textResponse('listo');
    },
  };
  tickets.seed('BACKLOG');

  await new RunTicketUseCase(
    tickets,
    llm,
    new FakeSandboxFactory((s) => (s.install = { status: 'installed', durationMs: 1, offline: true })),
    deliveryFor(tickets),
  ).execute('T-1');

  assert.match(seen[0] ?? '', /ya estan instaladas \(npm ci\)/);
  assert.match(seen[0] ?? '', /NO tiene red/);
});

test('un npm ci fallido no corta la corrida: los gates deciden', async () => {
  const { tickets, llm, useCase } = build([textResponse('listo')], (s) => {
    s.install = { status: 'failed', detail: 'ERESOLVE', durationMs: 10, offline: true };
  });
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.equal(llm.calls, 1, 'el agente trabaja igual');
  assert.equal(result.ok && result.ticket.status, 'PR_OPEN');
});

test('si el sandbox no puede cortar la red, el agente no arranca', async () => {
  const { tickets, llm, sandboxes, useCase } = build([textResponse('listo')], (s) => {
    s.installFails = new Error('No se pudo dejar el sandbox sin red');
  });
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  assert.equal(llm.calls, 0, 'un agente con la red del install es justo lo que se evita');
  const failed = await tickets.findById('T-1');
  assert.equal(failed?.status, 'FAILED');
  assert.match(failed?.statusReason ?? '', /run_error: No se pudo dejar el sandbox sin red/);
  assert.equal(sandboxes.created[0]!.stopped, 1);
});

// ─── Fixes del code review de la cadena (2026-11-28) ────────────────────────

test('el artefacto guarda el sha con que se sembro el sandbox', async () => {
  const { tickets, useCase } = build([textResponse('listo')]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal((await tickets.getRunArtifact(result.runId))?.baseSha, 'sha-of-main');
});

test('si la entrega lanza, el ticket queda reintentable con el motivo, no trabado mudo', async () => {
  const { tickets, useCase } = build([textResponse('listo')]);
  tickets.seed('BACKLOG');
  // La base se corta justo cuando la entrega lee el artefacto.
  tickets.getRunArtifact = async () => {
    throw new Error('connection terminated');
  };

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.delivery?.ok, false);
  const ticket = await tickets.findById('T-1');
  assert.equal(ticket?.status, 'IN_PROGRESS');
  assert.match(ticket?.statusReason ?? '', /^delivery_error: connection terminated/);
});

test('un GitHub caido un segundo en el preflight no mata el ticket: reintenta la cola', async () => {
  const { tickets, vcs, llm, useCase } = build([textResponse('listo')]);
  vcs.failAccess = new VcsError('unavailable', 'GitHub respondio 502');
  tickets.seed('ASSIGNED');

  await assert.rejects(useCase.execute('T-1'), /502/);

  assert.equal((await tickets.findById('T-1'))?.status, 'ASSIGNED', 'sigue en la cola');
  assert.equal(llm.calls, 0);
});

// ─── Fase 4a: el Reviewer antes del PR (ADR 0022) ──────────────────────────

function submit(verdict: 'approve' | 'request_changes', comments: string[] = []): LlmResponse {
  return {
    text: null,
    toolCalls: [
      {
        id: 'review',
        name: 'submit_review',
        arguments: { verdict, summary: `veredicto: ${verdict}`, comments: comments.map((comment) => ({ comment })) },
      },
    ],
    stopReason: 'tool_calls',
    usage: { input: 30, output: 10 },
  };
}

function buildWithReview(scripted: Array<LlmResponse | Error>, maxRounds = 2) {
  const tickets = new FakeTicketRepository();
  const llm = new FakeLlm(scripted);
  const sandboxes = new FakeSandboxFactory();
  const vcs = new FakeVcs();
  const useCase = new RunTicketUseCase(
    tickets,
    llm,
    sandboxes,
    deliveryFor(tickets, vcs),
    {},
    undefined,
    {},
    { enabled: true, maxRounds },
  );
  return { tickets, llm, vcs, useCase };
}

const eventTypes = (tickets: FakeTicketRepository) =>
  tickets.events.map((e) => e.event).filter((e) => e.type === 'phase' || e.type === 'review');

test('reviewer aprueba: dev, review, PR; el veredicto queda en la traza y en el PR', async () => {
  const { tickets, llm, vcs, useCase } = buildWithReview([textResponse('listo'), submit('approve')]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'PR_OPEN');
  assert.equal(llm.calls, 2);
  assert.deepEqual(
    eventTypes(tickets).map((e) => (e.type === 'phase' ? `${e.role}#${e.round}` : `review:${e.type === 'review' && e.verdict}`)),
    ['developer#1', 'reviewer#1', 'review:approve'],
  );
  assert.match(vcs.pullRequests[0]!.body, /### Revisión/);
  assert.match(vcs.pullRequests[0]!.body, /Ronda 1: aprobado/);
});

test('reviewer pide cambios: el Developer corre otra vez con los comentarios', async () => {
  const seen: string[] = [];
  const scripted = [
    textResponse('listo v1'),
    submit('request_changes', ['divide(1, 0) tiene que lanzar']),
    textResponse('listo v2'),
    submit('approve'),
  ];
  const tickets = new FakeTicketRepository();
  let n = 0;
  const llm: LlmPort = {
    modelName: 'spy',
    async complete({ messages }) {
      seen.push(JSON.stringify(messages));
      return scripted[n++]!;
    },
  };
  const useCase = new RunTicketUseCase(
    tickets,
    llm,
    new FakeSandboxFactory(),
    deliveryFor(tickets),
    {},
    undefined,
    {},
    { enabled: true, maxRounds: 2 },
  );
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(n, 4);
  // La tercera llamada es el Developer de la ronda 2: trae el comentario.
  assert.match(seen[2]!, /divide\(1, 0\) tiene que lanzar/);
  assert.match(seen[2]!, /pidió cambios antes de abrir el PR/);
  // Los tokens de todos los roles suman en la corrida.
  assert.equal(result.summary.inputTokens, 10 + 30 + 10 + 30);
});

test('con el tope de rondas el PR se abre igual, con los comentarios pendientes', async () => {
  const { tickets, vcs, useCase } = buildWithReview(
    [textResponse('v1'), submit('request_changes', ['falta el caso del cero'])],
    1,
  );
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'PR_OPEN', 'CI decide, no el Reviewer');
  assert.match(vcs.pullRequests[0]!.body, /Ronda 1: pidió cambios/);
  assert.match(vcs.pullRequests[0]!.body, /falta el caso del cero/);
});

test('un Reviewer que no entrega nada no frena el PR y queda registrado', async () => {
  const silent: LlmResponse = { text: null, toolCalls: [], stopReason: 'stop', usage: { input: 1, output: 1 } };
  const { tickets, useCase } = buildWithReview([textResponse('listo'), silent, silent]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'PR_OPEN');
  const review = tickets.events.map((e) => e.event).find((e) => e.type === 'review');
  assert.ok(review && review.type === 'review' && review.missing === true);
});

test('una revision en prosa vuelve al Developer como pedido de cambios (ADR 0024)', async () => {
  const seen: string[] = [];
  const scripted = [
    textResponse('listo v1'),
    textResponse('**Problemas detectados**\n1. No se eliminan acentos ni la ñ'),
    textResponse('sigo sin llamar a nada'),
    textResponse('listo v2'),
    submit('approve'),
  ];
  const tickets = new FakeTicketRepository();
  let n = 0;
  const llm: LlmPort = {
    modelName: 'spy',
    async complete({ messages }) {
      seen.push(JSON.stringify(messages));
      return scripted[n++]!;
    },
  };
  const vcs = new FakeVcs();
  const useCase = new RunTicketUseCase(
    tickets,
    llm,
    new FakeSandboxFactory(),
    deliveryFor(tickets, vcs),
    {},
    undefined,
    {},
    { enabled: true, maxRounds: 2 },
  );
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(n, 5);
  assert.match(seen[2]!, /Terminaste sin llamar a submit_review/, 'primero se le pide el veredicto');
  assert.match(seen[3]!, /acentos ni la ñ/, 'la objecion llega al Developer de la ronda 2');
  assert.deepEqual(
    eventTypes(tickets).map((e) => (e.type === 'review' ? `${e.verdict}${e.fromProse ? '(prosa)' : ''}` : e.type)),
    ['phase', 'phase', 'request_changes(prosa)', 'phase', 'phase', 'approve'],
  );
  assert.match(vcs.pullRequests[0]!.body, /Ronda 1: pidió cambios \(revisión escrita como texto/);
});

test('con el Reviewer apagado no hay fases: la corrida es la de siempre', async () => {
  const { tickets, llm, useCase } = build([textResponse('listo')]);
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  assert.equal(llm.calls, 1);
  assert.deepEqual(eventTypes(tickets), []);
});

test('un Developer cortado por presupuesto no pasa por review', async () => {
  const { tickets, llm, useCase } = buildWithReview(
    Array.from({ length: 30 }, () => toolResponse('echo vuelta')),
  );
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  assert.equal(llm.calls, 25, 'solo el Developer, hasta el tope de iteraciones');
  assert.ok(!eventTypes(tickets).some((e) => e.type === 'phase' && e.role === 'reviewer'));
});

test('con REVIEW_LLM_*, el Reviewer usa su propio modelo y el Developer el suyo', async () => {
  const dev = new FakeLlm([textResponse('listo')]);
  const reviewer = new FakeLlm([submit('approve')]);
  const tickets = new FakeTicketRepository();
  const useCase = new RunTicketUseCase(
    tickets,
    dev,
    new FakeSandboxFactory(),
    deliveryFor(tickets),
    {},
    undefined,
    {},
    { enabled: true, maxRounds: 2, llm: reviewer },
  );
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  assert.equal(dev.calls, 1);
  assert.equal(reviewer.calls, 1);
});

// ─── Fase 4b: QA antes del Developer (ADR 0026) ─────────────────────────────

const QA_FILE = '.qa-acceptance/clamp.test.mjs';
const QA_SECRET = "assert.throws(() => clamp(1, 3, 0), RangeError) // SECRETO-QA";

function submitQa(summary = 'cubre los tres requisitos'): LlmResponse {
  return {
    text: null,
    toolCalls: [{ id: 'qa', name: 'submit_qa', arguments: { summary } }],
    stopReason: 'tool_calls',
    usage: { input: 20, output: 10 },
  };
}

const tap = (failures: string[], total = 3) =>
  [
    'TAP version 13',
    ...failures.flatMap((name, i) => [
      `not ok ${i + 1} - ${name}`,
      '  ---',
      "  failureType: 'testCodeFailure'",
      `  error: 'fallo ${name}'`,
      '  ...',
    ]),
    `1..${total}`,
    `# tests ${total}`,
    `# pass ${total - failures.length}`,
    `# fail ${failures.length}`,
  ].join('\n');

/**
 * Un sandbox donde QA "escribio" un archivo, y cada corrida de sus tests
 * devuelve el siguiente resultado de `runs`.
 */
function qaSandbox(runs: string[][], written = [QA_FILE]) {
  return (sandbox: FakeSandbox) => {
    sandbox.contents.set(`/workspace/${QA_FILE}`, QA_SECRET);
    let run = 0;
    sandbox.onExec = (command) => {
      if (command.includes('find .qa-acceptance')) return { stdout: written.join('\n'), stderr: '', exitCode: 0 };
      if (command.includes('node --test')) {
        const failures = runs[Math.min(run++, runs.length - 1)]!;
        return { stdout: tap(failures), stderr: '', exitCode: failures.length ? 1 : 0 };
      }
      return undefined;
    };
  };
}

function buildWithQa(scripted: LlmResponse[], runs: string[][], maxRounds = 2, written?: string[]) {
  const tickets = new FakeTicketRepository();
  const seen: string[] = [];
  let n = 0;
  const llm: LlmPort = {
    modelName: 'spy',
    async complete({ messages }) {
      seen.push(JSON.stringify(messages));
      return scripted[n++] ?? textResponse('listo');
    },
  };
  const sandboxes = new FakeSandboxFactory(qaSandbox(runs, written));
  const vcs = new FakeVcs();
  const useCase = new RunTicketUseCase(
    tickets,
    llm,
    sandboxes,
    deliveryFor(tickets, vcs),
    {},
    undefined,
    {},
    undefined,
    { enabled: true, maxRounds },
  );
  return { tickets, vcs, sandboxes, seen, useCase };
}

const qaTrail = (tickets: FakeTicketRepository) =>
  tickets.events
    .map((e) => e.event)
    .flatMap((e) =>
      e.type === 'phase'
        ? [`${e.role}#${e.round}${e.cause ? `(${e.cause})` : ''}`]
        : e.type === 'qa_tests'
          ? [`qa_tests:${e.files.length}`]
          : e.type === 'qa'
            ? [`qa#${e.round}:${e.failed}`]
            : [],
    );

test('QA escribe antes, el Developer pasa sus tests: un solo Developer y PR', async () => {
  const { tickets, vcs, sandboxes, seen, useCase } = buildWithQa([submitQa(), textResponse('listo')], [[]]);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'PR_OPEN');
  assert.deepEqual(qaTrail(tickets), ['qa#1', 'qa_tests:1', 'developer#1', 'qa#1:0']);
  // El Developer nunca ve el test: ni en su tarea ni en el PR.
  assert.doesNotMatch(seen[1]!, /SECRETO-QA/);
  assert.doesNotMatch(vcs.pullRequests[0]!.body, /SECRETO-QA/);
  assert.match(vcs.pullRequests[0]!.body, /### QA/);
  assert.match(vcs.pullRequests[0]!.body, /3\/3 tests de aceptación/);

  // Los tests se sacan del workspace ANTES de que arranque el Developer.
  const cmds = sandboxes.created[0]!.commands;
  const firstRm = cmds.findIndex((c) => c.startsWith('rm -rf /workspace/.qa-acceptance'));
  const firstRun = cmds.findIndex((c) => c.includes('node --test'));
  assert.ok(firstRm >= 0 && firstRm < firstRun, 'se borran antes de correrlos');
  assert.ok(cmds.at(-1)!.startsWith('rm -rf /workspace/.qa-acceptance'), 'y se borran despues de correrlos');
});

test('fallan tests de QA: el Developer vuelve con el nombre y el motivo, no con el test', async () => {
  const { tickets, seen, useCase } = buildWithQa(
    [submitQa(), textResponse('v1'), textResponse('v2')],
    [['min > max lanza RangeError'], []],
  );
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.deepEqual(qaTrail(tickets), ['qa#1', 'qa_tests:1', 'developer#1', 'qa#1:1', 'developer#2(qa)', 'qa#2:0']);
  assert.match(seen[2]!, /min > max lanza RangeError: fallo min > max lanza RangeError/);
  assert.match(seen[2]!, /tests de aceptación que vos no ves/);
  assert.doesNotMatch(seen[2]!, /SECRETO-QA/);
});

test('con el tope de corridas de QA el PR se abre igual, con las fallas pendientes', async () => {
  const { tickets, vcs, useCase } = buildWithQa([submitQa(), textResponse('v1')], [['acota arriba']], 1);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'PR_OPEN', 'CI decide, no QA');
  assert.match(vcs.pullRequests[0]!.body, /Corrida 1: 2\/3 tests de aceptación/);
  assert.match(vcs.pullRequests[0]!.body, /acota arriba/);
});

test('si QA no deja tests, el Developer corre igual y no hay corrida de QA', async () => {
  const { tickets, useCase } = buildWithQa([submitQa('no supe'), textResponse('listo')], [[]], 2, []);
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(result.ticket.status, 'PR_OPEN');
  assert.deepEqual(qaTrail(tickets), ['qa#1', 'qa_tests:0', 'developer#1']);
  const qaTests = tickets.events.map((e) => e.event).find((e) => e.type === 'qa_tests');
  assert.ok(qaTests && qaTests.type === 'qa_tests' && qaTests.missing === true);
});

test('QA y Reviewer juntos: QA primero, después la revisión', async () => {
  const tickets = new FakeTicketRepository();
  const scripted = [submitQa(), textResponse('listo'), submit('approve')];
  let n = 0;
  const llm: LlmPort = { modelName: 'spy', complete: async () => scripted[n++] ?? textResponse('listo') };
  const useCase = new RunTicketUseCase(
    tickets,
    llm,
    new FakeSandboxFactory(qaSandbox([[]])),
    deliveryFor(tickets),
    {},
    undefined,
    {},
    { enabled: true, maxRounds: 2 },
    { enabled: true, maxRounds: 2 },
  );
  tickets.seed('BACKLOG');

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.deepEqual(qaTrail(tickets), ['qa#1', 'qa_tests:1', 'developer#1', 'qa#1:0', 'reviewer#1']);
});

// ─── ADR 0027: los tests de QA se reusan entre intentos del ticket ──────────

test('QA guarda el contenido de sus tests en la traza, para el próximo intento', async () => {
  const { tickets, useCase } = buildWithQa([submitQa(), textResponse('listo')], [[]]);
  tickets.seed('BACKLOG');

  await useCase.execute('T-1');

  const qaTests = tickets.events.map((e) => e.event).find((e) => e.type === 'qa_tests');
  assert.ok(qaTests && qaTests.type === 'qa_tests');
  assert.deepEqual(qaTests.tests, [{ path: QA_FILE, content: QA_SECRET }]);
});

test('en el reintento se reusan los tests del intento anterior: QA no corre ni gasta tokens', async () => {
  // Solo el Developer en el guion: si QA corriera, consumiria la respuesta.
  const { tickets, sandboxes, seen, useCase } = buildWithQa([textResponse('listo')], [[]]);
  tickets.seed('ASSIGNED');
  const previous = await tickets.startRun({ ticketId: 'T-1', model: 'spy' });
  await tickets.appendEvent(previous.id, 0, {
    type: 'qa_tests',
    files: [QA_FILE],
    summary: 'del intento 1',
    tests: [{ path: QA_FILE, content: 'TEST-DEL-INTENTO-1' }],
  });
  await tickets.finishRun(previous.id, { outcome: 'completed', iterations: 1, inputTokens: 1, outputTokens: 1 });

  const result = await useCase.execute('T-1');

  assert.ok(result.ok);
  assert.equal(seen.length, 1, 'una sola llamada al LLM: la del Developer');
  assert.deepEqual(qaTrail(tickets).filter((t) => !t.startsWith('qa#1:')), ['qa_tests:1', 'qa_tests:1', 'developer#1']);
  const reused = tickets.events.map((e) => e.event).filter((e) => e.type === 'qa_tests').at(-1);
  assert.ok(reused && reused.type === 'qa_tests' && reused.reused === true);
  // Se corrieron los tests viejos, no unos nuevos.
  const writes = sandboxes.created[0]!.writes.map((w) => w.content);
  assert.ok(writes.includes('TEST-DEL-INTENTO-1'));
  assert.doesNotMatch(seen[0]!, /TEST-DEL-INTENTO-1/, 'el Developer sigue sin verlos');
});
