import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DockerSandbox } from './docker.sandbox.js';

/**
 * El export contra un Docker de verdad (ADR 0021): modos de archivo, una
 * linea de base que el agente no puede romper, y el costo en un repo grande.
 *
 * El tarball se arma DENTRO de un container y no en el host: en Windows el
 * bit de ejecucion no sobrevive a NTFS, y lo que importa es como se comporta
 * en Linux. Corre con `npm run test:docker`, no en `npm test`.
 */

const IMAGE = 'node:22-bookworm-slim';

/** Un repo con la forma del tarball de GitHub, armado en Linux. */
function linuxTarball(script: string): Uint8Array {
  const r = spawnSync(
    'docker',
    ['run', '--rm', IMAGE, 'bash', '-c', `set -e; mkdir -p /r/o-r-sha && cd /r/o-r-sha && ${script} && tar -czf - -C /r o-r-sha`],
    { maxBuffer: 1 << 30 },
  );
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}

async function withSandbox(fn: (s: DockerSandbox) => Promise<void>): Promise<void> {
  const sandbox = new DockerSandbox();
  try {
    await sandbox.start();
    await fn(sandbox);
  } finally {
    await sandbox.stop();
  }
}

test('un script sembrado conserva el +x al editarlo, y un chmod +x es un cambio', { timeout: 300_000 }, async () => {
  await withSandbox(async (sandbox) => {
    await sandbox.seedWorkspace(
      linuxTarball(`mkdir scripts && printf '#!/bin/sh\\necho ci\\n' > scripts/ci.sh && chmod +x scripts/ci.sh && echo a > tool.sh`),
    );

    await sandbox.exec(`echo 'echo extra' >> scripts/ci.sh && chmod +x tool.sh`);
    const out = await sandbox.exportFiles();

    assert.deepEqual(
      out.files.map((f) => [f.path, f.executable ?? false]),
      [
        ['scripts/ci.sh', true],
        ['tool.sh', true],
      ],
    );
  });
});

test('un rm -rf /tmp/* del agente no rompe la linea de base', { timeout: 300_000 }, async () => {
  await withSandbox(async (sandbox) => {
    await sandbox.seedWorkspace(linuxTarball(`mkdir src && echo a > src/a.js && echo b > src/b.js`));

    await sandbox.exec(`rm -rf /tmp/* /tmp/.[!.]* 2>/dev/null; rm src/b.js; echo nuevo > src/c.js`);
    const out = await sandbox.exportFiles();

    // Antes: el manifest vivia en /tmp, y esto exportaba el repo entero sin
    // un solo borrado.
    assert.deepEqual(out.files.map((f) => f.path), ['src/c.js']);
    assert.deepEqual(out.deleted, ['src/b.js']);
  });
});

test('30.000 archivos: siembra y export en segundos, no en minutos', { timeout: 600_000 }, async () => {
  await withSandbox(async (sandbox) => {
    const archive = linuxTarball(
      `mkdir src && for i in $(seq 1 30000); do echo "export const v$i = $i;" > src/f$i.js; done`,
    );

    const t0 = Date.now();
    const seeded = await sandbox.seedWorkspace(archive);
    const seedMs = Date.now() - t0;
    await sandbox.exec(`echo x >> src/f1.js && rm src/f2.js`);
    const t1 = Date.now();
    const out = await sandbox.exportFiles();
    const exportMs = Date.now() - t1;

    assert.equal(seeded.files.length, 30_000);
    assert.deepEqual(out.files.map((f) => f.path), ['src/f1.js']);
    assert.deepEqual(out.deleted, ['src/f2.js']);
    // Con un proceso por archivo esto tardaba ~3 minutos y pasaba el techo.
    assert.ok(seedMs < 30_000, `siembra: ${seedMs} ms`);
    assert.ok(exportMs < 15_000, `export: ${exportMs} ms`);
    console.log(`  siembra ${seedMs} ms · export ${exportMs} ms`);
  });
});

test('show_diff del Reviewer: la imagen tiene diff y la copia original queda intacta', { timeout: 300_000 }, async () => {
  const { AgentRunner } = await import('../../domain/agent-runner.js');
  const { REVIEWER } = await import('../../domain/roles.js');
  await withSandbox(async (sandbox) => {
    await sandbox.seedWorkspace(linuxTarball(`mkdir src && printf 'export const a = 1;\n' > src/a.js`));
    await sandbox.exec(`printf 'export const a = 2;\n' > src/a.js && printf 'nuevo\n' > src/b.js`);

    const previews: string[] = [];
    let n = 0;
    const llm = {
      modelName: 'guion',
      async complete() {
        n++;
        const call = (name: string, args: Record<string, unknown>) => ({
          text: null,
          toolCalls: [{ id: `c${n}`, name, arguments: args }],
          stopReason: 'tool_calls' as const,
          usage: { input: 1, output: 1 },
        });
        if (n === 1) return call('show_diff', { path: 'src/a.js' });
        if (n === 2) return call('show_diff', { path: 'src/b.js' });
        return call('submit_review', { verdict: 'approve', summary: 'ok' });
      },
    };
    await new AgentRunner(llm, sandbox).run(
      'revisa',
      (e) => {
        if (e.type === 'tool_result') previews.push(e.preview);
      },
      { role: REVIEWER },
    );

    assert.match(previews[0]!, /-export const a = 1;/);
    assert.match(previews[0]!, /\+export const a = 2;/);
    assert.match(previews[1]!, /\+nuevo/, 'un archivo nuevo aparece entero con +');
  });
});
