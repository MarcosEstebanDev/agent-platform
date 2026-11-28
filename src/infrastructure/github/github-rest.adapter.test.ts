import test from 'node:test';
import assert from 'node:assert/strict';
import { VcsError } from '../../domain/ports/vcs.port.js';
import { GitHubRestAdapter } from './github-rest.adapter.js';

const TOKEN = 'github_pat_NO_DEBE_APARECER';

interface Call {
  method: string;
  path: string;
  body?: unknown;
  auth?: string | null;
}

/**
 * Un GitHub de mentira a nivel HTTP: rutas -> respuestas. Lo que se prueba
 * aca es el contrato con la API real (que endpoints, en que orden, como se
 * traducen los errores), no la logica de negocio, que ya vive en los tests de
 * los casos de uso.
 */
function fakeGitHub(routes: Record<string, (call: Call) => { status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get('authorization'),
    };
    calls.push(call);
    const key = `${call.method} ${url.pathname}`;
    const handler = routes[key];
    const res = handler ? handler(call) : { status: 404, body: { message: 'Not Found' } };
    return new Response(res.body === undefined ? null : JSON.stringify(res.body), {
      status: res.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, adapter: new GitHubRestAdapter({ token: TOKEN, fetch: fetchFn }) };
}

const R = '/repos/marcos/sandbox';

// ─── Commit sin clonar ──────────────────────────────────────────────────────

test('rama nueva: tree + commit sobre la base, y crea la ref', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}/git/ref/heads/main`]: () => ({ status: 200, body: { object: { sha: 'base-sha' } } }),
    [`GET ${R}/git/commits/base-sha`]: () => ({ status: 200, body: { tree: { sha: 'base-tree' } } }),
    [`POST ${R}/git/trees`]: () => ({ status: 201, body: { sha: 'new-tree' } }),
    [`POST ${R}/git/commits`]: () => ({ status: 201, body: { sha: 'new-commit' } }),
    [`POST ${R}/git/refs`]: () => ({ status: 201, body: {} }),
  });

  const { sha } = await adapter.commitFiles({
    repo: 'marcos/sandbox',
    branch: 'feature/TICKET-1',
    base: 'main',
    message: 'msg',
    files: [{ path: 'a.mjs', content: 'x' }],
    createOnly: true,
  });

  assert.equal(sha, 'new-commit');
  const tree = calls.find((c) => c.path.endsWith('/git/trees'))!.body as Record<string, unknown>;
  assert.equal(tree.base_tree, 'base-tree', 'los archivos se suman al repo, no lo reemplazan');
  assert.deepEqual(tree.tree, [{ path: 'a.mjs', mode: '100644', type: 'blob', content: 'x' }]);
  const commit = calls.find((c) => c.path.endsWith('/git/commits'))!.body as Record<string, unknown>;
  assert.deepEqual(commit.parents, ['base-sha']);
  const ref = calls.find((c) => c.path.endsWith('/git/refs'))!.body as Record<string, unknown>;
  assert.deepEqual(ref, { ref: 'refs/heads/feature/TICKET-1', sha: 'new-commit' });
});

test('rama existente con createOnly: branch_exists, sin escribir nada', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}/git/ref/heads/feature/TICKET-1`]: () => ({
      status: 200,
      body: { object: { sha: 'ajeno' } },
    }),
  });

  await assert.rejects(
    () =>
      adapter.commitFiles({
        repo: 'marcos/sandbox',
        branch: 'feature/TICKET-1',
        base: 'main',
        message: 'm',
        files: [],
        createOnly: true,
      }),
    (err: unknown) => err instanceof VcsError && err.kind === 'branch_exists',
  );
  assert.ok(calls.every((c) => c.method === 'GET'), 'solo lecturas');
});

test('rama existente sin createOnly: commit encima y fast-forward de la ref', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}/git/ref/heads/feature/TICKET-1`]: () => ({
      status: 200,
      body: { object: { sha: 'head' } },
    }),
    [`GET ${R}/git/commits/head`]: () => ({ status: 200, body: { tree: { sha: 't' } } }),
    [`POST ${R}/git/trees`]: () => ({ status: 201, body: { sha: 't2' } }),
    [`POST ${R}/git/commits`]: () => ({ status: 201, body: { sha: 'c2' } }),
    [`PATCH ${R}/git/refs/heads/feature/TICKET-1`]: () => ({ status: 200, body: {} }),
  });

  await adapter.commitFiles({
    repo: 'marcos/sandbox',
    branch: 'feature/TICKET-1',
    base: 'main',
    message: 'm',
    files: [{ path: 'a', content: 'b' }],
    createOnly: false,
  });

  const patch = calls.find((c) => c.method === 'PATCH')!.body as Record<string, unknown>;
  assert.deepEqual(patch, { sha: 'c2', force: false }, 'nunca force-push');
});

test('la ref creada por otro entre la lectura y la escritura: branch_exists', async () => {
  const { adapter } = fakeGitHub({
    [`GET ${R}/git/ref/heads/main`]: () => ({ status: 200, body: { object: { sha: 's' } } }),
    [`GET ${R}/git/commits/s`]: () => ({ status: 200, body: { tree: { sha: 't' } } }),
    [`POST ${R}/git/trees`]: () => ({ status: 201, body: { sha: 't2' } }),
    [`POST ${R}/git/commits`]: () => ({ status: 201, body: { sha: 'c' } }),
    [`POST ${R}/git/refs`]: () => ({
      status: 422,
      body: { message: 'Reference already exists' },
    }),
  });

  await assert.rejects(
    () =>
      adapter.commitFiles({
        repo: 'marcos/sandbox',
        branch: 'x',
        base: 'main',
        message: 'm',
        files: [{ path: 'a', content: 'b' }],
        createOnly: true,
      }),
    (err: unknown) => err instanceof VcsError && err.kind === 'branch_exists',
  );
});

// ─── Errores ────────────────────────────────────────────────────────────────

test('403 al escribir: forbidden con el permiso que falta, explicito', async () => {
  const { adapter } = fakeGitHub({
    [`GET ${R}/git/ref/heads/main`]: () => ({ status: 200, body: { object: { sha: 's' } } }),
    [`GET ${R}/git/commits/s`]: () => ({ status: 200, body: { tree: { sha: 't' } } }),
    [`POST ${R}/git/trees`]: () => ({
      status: 403,
      body: { message: 'Resource not accessible by personal access token' },
    }),
  });

  await assert.rejects(
    () =>
      adapter.commitFiles({
        repo: 'marcos/sandbox',
        branch: 'x',
        base: 'main',
        message: 'm',
        files: [{ path: 'a', content: 'b' }],
        createOnly: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof VcsError);
      assert.equal(err.kind, 'forbidden');
      assert.match(err.message, /Contents: Read and write/);
      return true;
    },
  );
});

test('5xx es unavailable: reintentable', async () => {
  const { adapter } = fakeGitHub({
    [`GET ${R}`]: () => ({ status: 502, body: { message: 'Bad Gateway' } }),
  });

  await assert.rejects(
    () => adapter.checkAccess('marcos/sandbox'),
    (err: unknown) => err instanceof VcsError && err.kind === 'unavailable',
  );
});

test('checkAccess: repo inexistente o invisible para el token es not_found', async () => {
  const { adapter } = fakeGitHub({});

  await assert.rejects(
    () => adapter.checkAccess('marcos/sandbox'),
    (err: unknown) => err instanceof VcsError && err.kind === 'not_found',
  );
});

test('el token va en el header, y nunca en una URL ni en un mensaje de error', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}`]: () => ({ status: 500, body: { message: `boom ${TOKEN}` } }),
  });

  const err = await adapter.checkAccess('marcos/sandbox').catch((e: unknown) => e);

  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  assert.ok(calls.every((c) => !c.path.includes(TOKEN)));
  assert.ok(err instanceof Error);
  assert.doesNotMatch(err.message, new RegExp(TOKEN), 'ni aunque GitHub lo devuelva');
});

// ─── Pull requests ──────────────────────────────────────────────────────────

test('findOpenPullRequest filtra por owner:rama y estado abierto', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}/pulls`]: () => ({
      status: 200,
      body: [{ number: 7, html_url: 'https://github.com/marcos/sandbox/pull/7' }],
    }),
  });

  const pr = await adapter.findOpenPullRequest('marcos/sandbox', 'feature/TICKET-1');

  assert.deepEqual(pr, { number: 7, url: 'https://github.com/marcos/sandbox/pull/7' });
  assert.match(calls[0]!.path, /head=marcos%3Afeature%2FTICKET-1/);
  assert.match(calls[0]!.path, /state=open/);
});

test('openPullRequest devuelve numero y url', async () => {
  const { calls, adapter } = fakeGitHub({
    [`POST ${R}/pulls`]: () => ({
      status: 201,
      body: { number: 8, html_url: 'https://github.com/marcos/sandbox/pull/8' },
    }),
  });

  const pr = await adapter.openPullRequest({
    repo: 'marcos/sandbox',
    branch: 'b',
    base: 'main',
    title: 't',
    body: 'cuerpo',
  });

  assert.equal(pr.number, 8);
  assert.deepEqual(calls[0]!.body, { title: 't', head: 'b', base: 'main', body: 'cuerpo' });
});

// ─── Checks ─────────────────────────────────────────────────────────────────

test('fetchChecks lee los check runs del HEAD del PR', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}/pulls/8`]: () => ({ status: 200, body: { head: { sha: 'head-sha' } } }),
    [`GET ${R}/commits/head-sha/check-runs`]: () => ({
      status: 200,
      body: {
        check_runs: [
          {
            name: 'test',
            status: 'completed',
            conclusion: 'failure',
            output: { title: '2 tests fallando', summary: 'Expected 401' },
          },
          { name: 'build', status: 'in_progress', conclusion: null, output: {} },
        ],
      },
    }),
  });

  const checks = await adapter.fetchChecks('marcos/sandbox', 8);

  assert.deepEqual(checks, [
    {
      name: 'test',
      status: 'completed',
      conclusion: 'failure',
      summary: '2 tests fallando: Expected 401',
    },
    { name: 'build', status: 'in_progress', conclusion: null, summary: undefined },
  ]);
  assert.ok(calls.some((c) => c.path.includes('per_page=100')));
});

// ─── Checks con un PAT: fallback a GitHub Actions (ADR 0014) ────────────────

const CHECKS_403 = () => ({
  status: 403,
  body: { message: 'Resource not accessible by personal access token' },
});

test('fetchChecks con 403 en check-runs cae a los jobs de Actions del HEAD', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}/pulls/8`]: () => ({ status: 200, body: { head: { sha: 'head-sha' } } }),
    [`GET ${R}/commits/head-sha/check-runs`]: CHECKS_403,
    [`GET ${R}/actions/runs`]: () => ({
      status: 200,
      body: { workflow_runs: [{ id: 41 }, { id: 42 }] },
    }),
    [`GET ${R}/actions/runs/41/jobs`]: () => ({
      status: 200,
      body: { jobs: [{ name: 'test', status: 'completed', conclusion: 'success' }] },
    }),
    [`GET ${R}/actions/runs/42/jobs`]: () => ({
      status: 200,
      body: {
        jobs: [
          { name: 'lint', status: 'in_progress', conclusion: null },
          { name: 'e2e', status: 'waiting', conclusion: null },
        ],
      },
    }),
  });

  const checks = await adapter.fetchChecks('marcos/sandbox', 8);

  assert.deepEqual(checks, [
    { name: 'test', status: 'completed', conclusion: 'success', summary: undefined },
    { name: 'lint', status: 'in_progress', conclusion: null, summary: undefined },
    { name: 'e2e', status: 'queued', conclusion: null, summary: undefined },
  ]);
  // Del commit HEAD, no de la rama: en un reintento la rama es la misma.
  assert.ok(calls.some((c) => c.path.includes('/actions/runs?head_sha=head-sha')));
});

test('fetchChecks con Actions todavia sin runs devuelve vacio (el dominio espera)', async () => {
  const { adapter } = fakeGitHub({
    [`GET ${R}/pulls/8`]: () => ({ status: 200, body: { head: { sha: 'head-sha' } } }),
    [`GET ${R}/commits/head-sha/check-runs`]: CHECKS_403,
    [`GET ${R}/actions/runs`]: () => ({ status: 200, body: { workflow_runs: [] } }),
  });

  assert.deepEqual(await adapter.fetchChecks('marcos/sandbox', 8), []);
});

test('fetchChecks sin permiso de checks ni de Actions: forbidden que nombra el permiso', async () => {
  const { adapter } = fakeGitHub({
    [`GET ${R}/pulls/8`]: () => ({ status: 200, body: { head: { sha: 'head-sha' } } }),
    [`GET ${R}/commits/head-sha/check-runs`]: CHECKS_403,
    [`GET ${R}/actions/runs`]: CHECKS_403,
  });

  await assert.rejects(adapter.fetchChecks('marcos/sandbox', 8), (err: unknown) => {
    assert.ok(err instanceof VcsError);
    assert.equal(err.kind, 'forbidden');
    assert.match(err.message, /Actions: Read-only/);
    return true;
  });
});

test('fetchChecks no cae a Actions por errores que no son de permiso', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}/pulls/8`]: () => ({ status: 200, body: { head: { sha: 'head-sha' } } }),
    [`GET ${R}/commits/head-sha/check-runs`]: () => ({ status: 502, body: { message: 'bad' } }),
  });

  await assert.rejects(adapter.fetchChecks('marcos/sandbox', 8), (err: unknown) => {
    assert.ok(err instanceof VcsError);
    assert.equal(err.kind, 'unavailable');
    return true;
  });
  assert.ok(!calls.some((c) => c.path.includes('/actions/')));
});

test('un job de Actions en rojo trae como resumen el error de su log', async () => {
  const log = [
    '2026-11-28T02:48:04Z ##[group]Run node --test',
    '2026-11-28T02:48:04Z ##[endgroup]',
    '2026-11-28T02:48:04Z # ReferenceError: require is not defined in ES module scope',
    '2026-11-28T02:48:04Z not ok 1 - test/divide.test.js',
    '2026-11-28T02:48:04Z ##[error]Process completed with exit code 1.',
  ].join('\n');
  const fetchFn: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (path === `${R}/pulls/8`) return json(200, { head: { sha: 'head-sha' } });
    if (path === `${R}/commits/head-sha/check-runs`) return json(403, { message: 'nope' });
    if (path === `${R}/actions/runs`) return json(200, { workflow_runs: [{ id: 41 }] });
    if (path === `${R}/actions/runs/41/jobs`) {
      return json(200, {
        jobs: [
          { id: 7, name: 'test', status: 'completed', conclusion: 'failure' },
          { id: 8, name: 'lint', status: 'completed', conclusion: 'success' },
        ],
      });
    }
    if (path === `${R}/actions/jobs/7/logs`) return new Response(log, { status: 200 });
    return json(404, { message: 'Not Found' });
  };
  const adapter = new GitHubRestAdapter({ token: TOKEN, fetch: fetchFn });

  const [test, lint] = await adapter.fetchChecks('marcos/sandbox', 8);

  assert.match(test!.summary ?? '', /ReferenceError: require is not defined/);
  assert.match(test!.summary ?? '', /not ok 1/);
  // De los verdes no se baja nada: no hay nada que explicar.
  assert.equal(lint!.summary, undefined);
});

test('si el log no se puede bajar, el check queda sin resumen y el veredicto no cambia', async () => {
  const { adapter } = fakeGitHub({
    [`GET ${R}/pulls/8`]: () => ({ status: 200, body: { head: { sha: 'head-sha' } } }),
    [`GET ${R}/commits/head-sha/check-runs`]: CHECKS_403,
    [`GET ${R}/actions/runs`]: () => ({ status: 200, body: { workflow_runs: [{ id: 41 }] } }),
    [`GET ${R}/actions/runs/41/jobs`]: () => ({
      status: 200,
      body: { jobs: [{ id: 7, name: 'test', status: 'completed', conclusion: 'failure' }] },
    }),
    [`GET ${R}/actions/jobs/7/logs`]: () => ({ status: 410, body: { message: 'Gone' } }),
  });

  const [check] = await adapter.fetchChecks('marcos/sandbox', 8);

  assert.equal(check!.conclusion, 'failure');
  assert.equal(check!.summary, undefined);
});

// ─── Snapshot del repo (spec 006) ───────────────────────────────────────────

function binaryGitHub(respond: (path: string) => Response) {
  const paths: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    // El sha se resuelve antes del tarball; el test configura solo el tarball.
    if (url.pathname.includes('/commits/')) {
      return new Response(JSON.stringify({ sha: 'abc123' }), { status: 200 });
    }
    return respond(url.pathname);
  };
  return { paths, adapter: new GitHubRestAdapter({ token: TOKEN, fetch: fetchFn }) };
}

test('baja el tarball de la ref pedida, entero y en binario', async () => {
  const bytes = new Uint8Array([0x1f, 0x8b, 0, 1, 2, 255]);
  const { paths, adapter } = binaryGitHub(() => new Response(bytes, { status: 200 }));

  const snap = await adapter.fetchSnapshot('marcos/sandbox', 'feature/TICKET-1');

  // Primero el sha exacto, despues el tarball DE ESE sha: entre las dos
  // requests la rama puede moverse, y el sha tiene que ser el que se bajo.
  assert.deepEqual(paths, [`${R}/commits/feature%2FTICKET-1`, `${R}/tarball/abc123`]);
  assert.equal(snap.ref, 'feature/TICKET-1');
  assert.equal(snap.sha, 'abc123');
  assert.deepEqual([...snap.archive], [...bytes], 'el byte nulo y el 255 sobreviven');
});

test('un snapshot que pasa el techo es too_large, aunque no declare el largo', async () => {
  // Un stream sin content-length: el techo se tiene que aplicar leyendo.
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(100));
      c.close();
    },
  });
  const { adapter } = binaryGitHub(() => new Response(stream, { status: 200 }));

  await assert.rejects(
    adapter.fetchSnapshot('marcos/sandbox', 'main', { maxBytes: 250 }),
    (err: unknown) => err instanceof VcsError && err.kind === 'too_large',
  );
});

test('si GitHub declara un largo mayor al techo, ni se lee el cuerpo', async () => {
  const { adapter } = binaryGitHub(
    () => new Response('x', { status: 200, headers: { 'content-length': '999999' } }),
  );

  await assert.rejects(
    adapter.fetchSnapshot('marcos/sandbox', 'main', { maxBytes: 10 }),
    (err: unknown) => err instanceof VcsError && err.kind === 'too_large',
  );
});

test('una ref inexistente es not_found, y el token no aparece en el error', async () => {
  const { adapter } = binaryGitHub(
    () => new Response(JSON.stringify({ message: `Not Found ${TOKEN}` }), { status: 404 }),
  );

  await assert.rejects(adapter.fetchSnapshot('marcos/sandbox', 'nope'), (err: unknown) => {
    assert.ok(err instanceof VcsError && err.kind === 'not_found');
    assert.doesNotMatch(err.message, new RegExp(TOKEN));
    return true;
  });
});

test('los borrados van al tree con sha null, junto a los archivos escritos', async () => {
  const { calls, adapter } = fakeGitHub({
    [`GET ${R}/git/ref/heads/main`]: () => ({ status: 200, body: { object: { sha: 'base-sha' } } }),
    [`GET ${R}/git/commits/base-sha`]: () => ({ status: 200, body: { tree: { sha: 'base-tree' } } }),
    [`POST ${R}/git/trees`]: () => ({ status: 201, body: { sha: 'new-tree' } }),
    [`POST ${R}/git/commits`]: () => ({ status: 201, body: { sha: 'new-commit' } }),
    [`POST ${R}/git/refs`]: () => ({ status: 201, body: {} }),
  });

  await adapter.commitFiles({
    repo: 'marcos/sandbox',
    branch: 'feature/TICKET-1',
    base: 'main',
    message: 'msg',
    files: [{ path: 'a.mjs', content: 'x' }],
    deletions: ['legacy.mjs'],
    createOnly: true,
  });

  const tree = calls.find((c) => c.path.endsWith('/git/trees'))!.body as Record<string, unknown>;
  assert.equal(tree.base_tree, 'base-tree');
  assert.deepEqual(tree.tree, [
    { path: 'a.mjs', mode: '100644', type: 'blob', content: 'x' },
    { path: 'legacy.mjs', mode: '100644', type: 'blob', sha: null },
  ]);
});
