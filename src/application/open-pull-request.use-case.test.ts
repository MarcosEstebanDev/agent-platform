import test from 'node:test';
import assert from 'node:assert/strict';
import { VcsError } from '../domain/ports/vcs.port.js';
import { FakeTicketRepository, FakeVcs } from './fakes.js';
import { OpenPullRequestUseCase } from './open-pull-request.use-case.js';

const REPO = 'marcos/sandbox';
const SECRET = 'github_pat_SECRETO_que_no_debe_filtrarse';

/**
 * Un ticket en IN_PROGRESS con una corrida terminada y su trabajo rescatado:
 * el estado exacto en que RunTicketUseCase le pasa la posta a este caso de uso.
 */
async function build(
  files = [{ path: 'calc.mjs', content: 'export {}', bytes: 9 }],
  deleted: string[] = [],
) {
  const tickets = new FakeTicketRepository();
  const vcs = new FakeVcs();
  const useCase = new OpenPullRequestUseCase(tickets, vcs, {
    repo: REPO,
    base: 'main',
    secrets: [SECRET],
  });

  tickets.seed('IN_PROGRESS');
  const run = await tickets.startRun({ ticketId: 'T-1', model: 'fake-model' });
  await tickets.appendEvent(run.id, 0, {
    type: 'tool_call',
    name: 'bash',
    args: { command: 'node --test' },
  });
  await tickets.appendEvent(run.id, 1, {
    type: 'tool_result',
    name: 'bash',
    ok: true,
    preview: 'exit code: 0',
  });
  await tickets.appendEvent(run.id, 2, { type: 'text', text: 'Soy un genio' });
  await tickets.finishRun(run.id, {
    outcome: 'completed',
    iterations: 4,
    inputTokens: 2000,
    outputTokens: 400,
  });
  await tickets.saveRunArtifact(run.id, {
    files,
    skipped: [],
    totalBytes: files.reduce((s, f) => s + f.bytes, 0),
    truncated: false,
    deleted,
  });

  return { tickets, vcs, useCase, runId: run.id };
}

// ─── Camino feliz ───────────────────────────────────────────────────────────

test('commitea en feature/TICKET-<id> y deja el ticket en PR_OPEN', async () => {
  const { tickets, vcs, useCase, runId } = await build();

  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, true);
  const commits = vcs.branches.get('feature/TICKET-T-1');
  assert.ok(commits, 'la rama tiene que existir');
  assert.deepEqual(commits[0]!.files, [{ path: 'calc.mjs', content: 'export {}' }]);

  const ticket = await tickets.findById('T-1');
  assert.equal(ticket?.status, 'PR_OPEN');
  assert.equal(ticket?.branch, 'feature/TICKET-T-1');
  assert.equal(ticket?.prNumber, vcs.pullRequests[0]!.number);
  assert.equal(ticket?.prUrl, vcs.pullRequests[0]!.url);
});

test('el cuerpo del PR sale de la traza, no del texto del agente', async () => {
  const { vcs, useCase, runId } = await build();

  await useCase.execute('T-1', runId);

  const body = vcs.pullRequests[0]!.body;
  assert.match(body, /`node --test` → exit 0/);
  assert.match(body, /Corrida: RUN-1/);
  assert.doesNotMatch(body, /Soy un genio/);
});

test('sin runId usa la ultima corrida del ticket', async () => {
  const { vcs, useCase } = await build();

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, true);
  assert.equal(vcs.pullRequests.length, 1);
});

// ─── Modos de falla (spec 003) ──────────────────────────────────────────────

test('rama ajena con el mismo nombre: reintenta con sufijo -2', async () => {
  const { tickets, vcs, useCase, runId } = await build();
  vcs.seedBranch('feature/TICKET-T-1');

  await useCase.execute('T-1', runId);

  assert.equal((await tickets.findById('T-1'))?.branch, 'feature/TICKET-T-1-2');
  assert.equal(vcs.branches.get('feature/TICKET-T-1')!.length, 1, 'no se escribio encima');
});

test('si el PR falla pero el push salio: queda IN_PROGRESS con la rama guardada', async () => {
  const { tickets, vcs, useCase, runId } = await build();
  vcs.failOpenPr = new VcsError('unavailable', 'GitHub 502');

  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'pr_failed');
  const ticket = await tickets.findById('T-1');
  assert.equal(ticket?.status, 'IN_PROGRESS');
  assert.equal(ticket?.branch, 'feature/TICKET-T-1');
  assert.match(ticket?.statusReason ?? '', /GitHub 502/);
});

test('reintentar el PR no vuelve a crear la rama ni duplica el commit', async () => {
  const { tickets, vcs, useCase, runId } = await build();
  vcs.failOpenPr = new VcsError('unavailable', 'GitHub 502');
  await useCase.execute('T-1', runId);

  vcs.failOpenPr = undefined;
  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, true);
  assert.equal(vcs.branches.size, 1, 'una sola rama');
  assert.equal(vcs.branches.get('feature/TICKET-T-1')!.length, 1, 'un solo commit');
  assert.equal((await tickets.findById('T-1'))?.status, 'PR_OPEN');
});

test('si el PR ya existe (otro intento lo abrio), se reusa en vez de fallar', async () => {
  const { tickets, vcs, useCase, runId } = await build();
  await vcs.openPullRequest({
    repo: REPO,
    branch: 'feature/TICKET-T-1',
    base: 'main',
    title: 'x',
    body: 'x',
  });
  await tickets.updateDelivery('T-1', { branch: 'feature/TICKET-T-1' });

  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, true);
  assert.equal(vcs.pullRequests.length, 1);
});

test('sin permiso de escritura: FAILED con el scope que falta', async () => {
  const { tickets, vcs, useCase, runId } = await build();
  vcs.failCommit = new VcsError('forbidden', 'Al token le falta "Contents: Read and write"');

  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, false);
  const ticket = await tickets.findById('T-1');
  assert.equal(ticket?.status, 'FAILED');
  assert.match(ticket?.statusReason ?? '', /Contents: Read and write/);
});

test('GitHub caido al pushear: IN_PROGRESS reintentable, no FAILED', async () => {
  const { tickets, vcs, useCase, runId } = await build();
  vcs.failCommit = new VcsError('unavailable', 'timeout');

  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'push_failed');
  assert.equal((await tickets.findById('T-1'))?.status, 'IN_PROGRESS');
});

test('sin artefacto no hay PR: FAILED explicando por que', async () => {
  const { tickets, vcs, useCase, runId } = await build([]);

  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'no_artifact');
  assert.equal(vcs.branches.size, 0);
  const ticket = await tickets.findById('T-1');
  assert.equal(ticket?.status, 'FAILED');
  assert.match(ticket?.statusReason ?? '', /artefacto/i);
});

test('un ticket fuera de IN_PROGRESS no abre PR', async () => {
  const { tickets, vcs, useCase } = await build();
  await tickets.transition('T-1', 'IN_PROGRESS', 'FAILED');

  const result = await useCase.execute('T-1');

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'invalid_status');
  assert.equal(vcs.branches.size, 0);
});

test('el PAT no aparece en ninguna fila de agent_events ni en el ticket', async () => {
  const { tickets, vcs, useCase, runId } = await build();
  // El peor caso: un adapter que se equivoca y mete el token en el mensaje.
  vcs.failOpenPr = new VcsError('unavailable', `fallo con Bearer ${SECRET}`);

  await useCase.execute('T-1', runId);

  const dump = JSON.stringify({ events: tickets.events, ticket: await tickets.findById('T-1') });
  assert.doesNotMatch(dump, new RegExp(SECRET));
});

test('preflight: un repo inaccesible se detecta sin tocar nada mas', async () => {
  const { vcs, useCase } = await build();
  vcs.failAccess = new VcsError('not_found', 'No existe marcos/sandbox o el token no lo ve');

  await assert.rejects(() => useCase.preflight(), /No existe marcos\/sandbox/);
  assert.deepEqual(vcs.accessChecks, [REPO]);
});

// ─── Borrados (ADR 0019) ────────────────────────────────────────────────────

test('un PR que solo borra es legitimo: commitea el borrado y abre el PR', async () => {
  const { tickets, vcs, useCase, runId } = await build([], ['legacy.mjs']);

  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, true);
  const commits = vcs.branches.get('feature/TICKET-T-1')!;
  assert.deepEqual(commits[0]!.files, []);
  assert.deepEqual(commits[0]!.deletions, ['legacy.mjs']);
  assert.match(vcs.pullRequests[0]!.body, /### Archivos borrados\n\n- `legacy.mjs`/);
  assert.equal((await tickets.findById('T-1'))?.status, 'PR_OPEN');
});

test('borrados y cambios viajan en el mismo commit', async () => {
  const { vcs, useCase, runId } = await build(undefined, ['old.mjs']);

  await useCase.execute('T-1', runId);

  const [commit] = vcs.branches.get('feature/TICKET-T-1')!;
  assert.deepEqual(commit!.files.map((f) => f.path), ['calc.mjs']);
  assert.deepEqual(commit!.deletions, ['old.mjs']);
});

test('en un ciclo de correccion los borrados tambien van a la rama existente', async () => {
  const { tickets, vcs, useCase, runId } = await build([], ['old.mjs']);
  await useCase.execute('T-1', runId);
  // El camino real del reintento por gates, con el PR abierto y la rama.
  for (const [from, to] of [
    ['PR_OPEN', 'CHECKS_RUNNING'],
    ['CHECKS_RUNNING', 'CHANGES_REQUESTED'],
    ['CHANGES_REQUESTED', 'ASSIGNED'],
    ['ASSIGNED', 'IN_PROGRESS'],
  ] as const) {
    await tickets.transition('T-1', from, to);
  }
  const second = await newRun(tickets, runId, { deleted: ['old.mjs'] });

  const result = await useCase.execute('T-1', second);

  assert.equal(result.ok, true);
  const commits = vcs.branches.get('feature/TICKET-T-1')!;
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[1]!.deletions, ['old.mjs']);
});

/** Una corrida nueva, terminada y con su artefacto: la del reintento. */
async function newRun(
  tickets: FakeTicketRepository,
  _previous: string,
  artifact: { files?: Array<{ path: string; content: string; bytes: number }>; deleted?: string[]; baseSha?: string },
): Promise<string> {
  const run = await tickets.startRun({ ticketId: 'T-1', model: 'fake-model' });
  await tickets.finishRun(run.id, { outcome: 'completed', iterations: 1, inputTokens: 1, outputTokens: 1 });
  const files = artifact.files ?? [];
  await tickets.saveRunArtifact(
    run.id,
    {
      files,
      skipped: [],
      totalBytes: files.reduce((s, f) => s + f.bytes, 0),
      truncated: false,
      deleted: artifact.deleted ?? [],
    },
    { baseSha: artifact.baseSha ?? null },
  );
  return run.id;
}

// ─── Fixes del code review de la cadena (2026-11-28) ────────────────────────

test('el commit se arma sobre el sha sembrado, no sobre la punta actual de la base', async () => {
  const { vcs, useCase, tickets } = await build();
  const run = await newRun(tickets, '', {
    files: [{ path: 'a.mjs', content: 'x', bytes: 1 }],
    baseSha: 'sha-sembrado',
  });

  await useCase.execute('T-1', run);

  assert.equal(vcs.branches.get('feature/TICKET-T-1')![0]!.parent, 'sha-sembrado');
});

test('si la rama del ticket se movio desde la siembra, FAILED en vez de pisar', async () => {
  const { vcs, useCase, tickets, runId } = await build();
  await useCase.execute('T-1', runId);
  for (const [from, to] of [
    ['PR_OPEN', 'CHECKS_RUNNING'],
    ['CHECKS_RUNNING', 'CHANGES_REQUESTED'],
    ['CHANGES_REQUESTED', 'ASSIGNED'],
    ['ASSIGNED', 'IN_PROGRESS'],
  ] as const) {
    await tickets.transition('T-1', from, to);
  }
  vcs.diverge = true;
  const second = await newRun(tickets, runId, {
    files: [{ path: 'a.mjs', content: 'y', bytes: 1 }],
    baseSha: 'sha-viejo-de-la-rama',
  });

  const result = await useCase.execute('T-1', second);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'diverged');
  assert.equal((await tickets.findById('T-1'))?.status, 'FAILED');
  assert.equal(vcs.branches.get('feature/TICKET-T-1')!.length, 1, 'no se escribio encima');
});

test('un script del repo conserva el bit de ejecucion en el commit', async () => {
  const { vcs, useCase, runId } = await build([
    { path: 'scripts/ci.sh', content: 'echo', bytes: 4, executable: true } as never,
  ]);

  await useCase.execute('T-1', runId);

  assert.deepEqual(vcs.branches.get('feature/TICKET-T-1')![0]!.files, [
    { path: 'scripts/ci.sh', content: 'echo', executable: true },
  ]);
});

test('rama guardada sin PR y una corrida NUEVA: su trabajo se commitea, no se tira', async () => {
  // El worker pusheo y murio antes del PR; alguien reencolo el ticket.
  const { vcs, useCase, tickets } = await build();
  tickets.seed('IN_PROGRESS', 'T-1', {
    branch: 'feature/TICKET-T-1',
    deliveredRunId: 'corrida-vieja',
  });
  vcs.branches.set('feature/TICKET-T-1', [{ message: 'viejo', files: [], deletions: [] }]);
  const nueva = await newRun(tickets, '', { files: [{ path: 'nuevo.mjs', content: 'n', bytes: 1 }] });

  const result = await useCase.execute('T-1', nueva);

  assert.equal(result.ok, true);
  const commits = vcs.branches.get('feature/TICKET-T-1')!;
  assert.equal(commits.length, 2, 'el trabajo nuevo tiene su commit');
  assert.deepEqual(commits[1]!.files.map((f) => f.path), ['nuevo.mjs']);
  assert.equal((await tickets.findById('T-1'))?.deliveredRunId, nueva);
});

test('el PR no se puede abrir mientras la corrida sigue en curso', async () => {
  const { tickets, vcs, useCase } = await build();
  // La corrida de un reintento, todavia trabajando: sin finishRun ni artefacto.
  const running = await tickets.startRun({ ticketId: 'T-1', model: 'fake-model' });

  // Lo que hace la API: sin runId elige la ultima, que es la que corre.
  const result = await useCase.execute('T-1', running.id);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'invalid_status');
  assert.equal((await tickets.findById('T-1'))?.status, 'IN_PROGRESS', 'no la mata');
  assert.equal(vcs.branches.size, 0);
});

test('preflight conserva el tipo del error, tachado', async () => {
  const { vcs, useCase } = await build();
  vcs.failAccess = new VcsError('unavailable', `GitHub respondio 502 con ${SECRET}`);

  await assert.rejects(useCase.preflight(), (err: unknown) => {
    assert.ok(err instanceof VcsError && err.kind === 'unavailable');
    assert.doesNotMatch(err.message, new RegExp(SECRET));
    return true;
  });
});

// ─── Épicas: PRs encadenados (ADR 0028) ─────────────────────────────────────

test('un hijo encadenado abre el PR contra la rama de su dependencia, no contra main', async () => {
  const { tickets, vcs, useCase, runId } = await build();
  tickets.patch('T-1', { baseBranch: 'feature/TICKET-area' });

  const result = await useCase.execute('T-1', runId);

  assert.equal(result.ok, true);
  assert.equal(vcs.pullRequests[0]!.base, 'feature/TICKET-area');
});

test('sin rama base, el PR va contra la base del repo como siempre', async () => {
  const { vcs, useCase, runId } = await build();
  await useCase.execute('T-1', runId);
  assert.equal(vcs.pullRequests[0]!.base, 'main');
});
