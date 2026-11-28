import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DockerSandbox } from './docker.sandbox.js';

/**
 * ADR 0020 contra un Docker de verdad: la red del install se corta y el
 * agente no la hereda.
 *
 * Es lo unico de la feature que un doble no puede probar: que
 * `docker network disconnect` deje al container sin salida. Necesita Docker y
 * red en el host (npm ci baja `is-odd`), asi que no entra en `npm test`
 * (el nombre no termina en .test.ts): se corre con `npm run test:docker`.
 */
const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

/** El tarball con la forma del de GitHub: todo adentro de `owner-repo-sha/`. */
function tarball(dir: string): Uint8Array {
  const r = spawnSync(
    'tar',
    ['-czf', '-', '--transform', `s,^\\.,owner-${dir}-sha,`, '-C', join(fixtures, dir), '.'],
    { encoding: 'buffer' },
  );
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}

/** Sale 0 si hay salida a internet, distinto de 0 si no. */
const NET_PROBE =
  `node -e "fetch('https://registry.npmjs.org/',{signal:AbortSignal.timeout(5000)})` +
  `.then(()=>process.exit(0),()=>process.exit(7))"`;

test('con lockfile: instala con red, la corta, y el agente no la tiene', { timeout: 600_000 }, async () => {
  const sandbox = new DockerSandbox({ install: 'lockfile' });
  try {
    await sandbox.start();
    await assert.rejects(sandbox.exec('true'), /red del install/, 'falla cerrado antes del install');

    await sandbox.seedWorkspace(tarball('deps-repo'));
    const deps = await sandbox.installDependencies();

    assert.equal(deps.status, 'installed', deps.detail ?? '');
    assert.equal(deps.offline, true);
    const required = await sandbox.exec(`node -e "console.log(require('is-odd')(3))"`);
    assert.equal(required.stdout.trim(), 'true', 'la dependencia quedo instalada');
    const probe = await sandbox.exec(NET_PROBE);
    assert.notEqual(probe.exitCode, 0, 'despues del install el sandbox no tiene red');
    const exported = await sandbox.exportFiles();
    assert.deepEqual(exported.files, [], 'node_modules no viaja al PR');
  } finally {
    await sandbox.stop();
  }
});

test('sin lockfile: no instala y tampoco deja red', { timeout: 300_000 }, async () => {
  const sandbox = new DockerSandbox({ install: 'lockfile' });
  try {
    await sandbox.start();
    await sandbox.seedWorkspace(tarball('no-lock-repo'));

    const deps = await sandbox.installDependencies();

    assert.equal(deps.status, 'skipped');
    assert.equal((await sandbox.exec(NET_PROBE)).exitCode === 0, false);
  } finally {
    await sandbox.stop();
  }
});
