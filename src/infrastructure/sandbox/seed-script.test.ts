import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildExportScript,
  buildSeedScript,
  parseExportOutput,
  parseSeedOutput,
} from './docker.sandbox.js';

/**
 * La siembra y el filtro del export contra un bash de verdad, sin Docker.
 *
 * Los dos scripts son shell armado desde TypeScript: un test que solo mira el
 * string no ve un `grep` mal citado ni un `tar` que no encuentra el directorio.
 * Si no hay bash (Windows sin Git), se saltean en vez de mentir que pasan.
 */

const hasBash = spawnSync('bash', ['-c', 'command -v tar sha1sum base64'], { encoding: 'utf8' })
  .status === 0;

/** Ruta que bash entiende: en Windows, C:\x -> /c/x (tar lee "C:" como host). */
function posix(path: string): string {
  return process.platform === 'win32'
    ? execFileSync('cygpath', ['-u', path], { encoding: 'utf8' }).trim()
    : path;
}

function bashBytes(script: string, input?: Buffer): Buffer {
  const r = spawnSync('bash', ['-c', script], { input, encoding: 'buffer' });
  if (r.status !== 0) {
    throw new Error(`bash salio ${r.status}: ${r.stderr.toString()}`);
  }
  return r.stdout;
}

function bash(script: string, input?: Buffer): string {
  return bashBytes(script, input).toString('utf8');
}

/**
 * Arma un tar.gz con la forma del de GitHub: todo adentro de un directorio
 * `owner-repo-sha/`. Los archivos se crean con printf para no depender de
 * como escribe Node en cada sistema.
 */
function githubTarball(root: string): Buffer {
  bash(`
    set -e
    src='${root}/src/marcos-playground-abc123'
    mkdir -p "$src/src" "$src/node_modules/dep"
    printf '{"name":"playground","scripts":{"test":"node --test"}}' > "$src/package.json"
    printf 'export const sum = (a, b) => a + b;\\n' > "$src/src/sum.js"
    printf 'con espacio' > "$src/src/mi archivo.txt"
    printf 'pesado' > "$src/node_modules/dep/index.js"
  `);
  const r = spawnSync('bash', ['-c', `tar -czf - -C '${root}/src' marcos-playground-abc123`], {
    encoding: 'buffer',
  });
  return r.stdout;
}

function scenario() {
  const dir = mkdtempSync(join(tmpdir(), 'seed-'));
  const root = posix(dir);
  const workspace = `${root}/workspace`;
  const out = parseSeedOutput(
    bashBytes(buildSeedScript(workspace, undefined, `${root}/original`), githubTarball(root)),
  );
  // La linea de base vuelve al export por stdin, como hace el adapter.
  const exportWith = (options = {}) =>
    parseExportOutput(bash(buildExportScript(options, workspace, out.time), out.manifest));
  return {
    dir,
    workspace,
    seeded: out.files,
    manifest: out.manifest,
    exportNow: () => exportWith(),
    exportWith,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('la siembra abre el tarball sin el directorio de GitHub y lista lo sembrado', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    assert.deepEqual(s.seeded, ['package.json', 'src/mi archivo.txt', 'src/sum.js']);
    assert.ok(!s.seeded.some((f) => f.includes('node_modules')), 'se poda como el export');
  } finally {
    s.cleanup();
  }
});

test('recien sembrado, el export no trae nada', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    const out = s.exportNow();
    assert.deepEqual(out.files, []);
    assert.equal(out.truncated, false);
  } finally {
    s.cleanup();
  }
});

test('el export trae solo lo nuevo y lo modificado', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    bash(`
      printf 'export const sum = (a, b) => Number(a) + Number(b);\\n' > '${s.workspace}/src/sum.js'
      mkdir -p '${s.workspace}/test'
      printf 'test' > '${s.workspace}/test/sum.test.js'
    `);

    const out = s.exportNow();

    assert.deepEqual(out.files.map((f) => f.path), ['src/sum.js', 'test/sum.test.js']);
    assert.match(out.files[0]!.content, /Number\(a\)/);
  } finally {
    s.cleanup();
  }
});

test('los archivos sin cambios no consumen el presupuesto de bytes', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    bash(`printf 'nuevo' > '${s.workspace}/nuevo.txt'`);

    // Techo de 5 bytes: entra justo "nuevo". Si package.json contara, no.
    const out = s.exportWith({ maxTotalBytes: 5 });

    assert.deepEqual(out.files.map((f) => f.path), ['nuevo.txt']);
    assert.equal(out.truncated, false);
  } finally {
    s.cleanup();
  }
});

test('sin manifest, el export trae todo: el comportamiento de antes', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    const out = parseExportOutput(bash(buildExportScript({}, s.workspace)));
    assert.equal(out.files.length, 3);
  } finally {
    s.cleanup();
  }
});

// ─── Borrados (ADR 0019) ────────────────────────────────────────────────────

test('un archivo sembrado que el agente borra sale como borrado, sin contenido', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    bash(`rm '${s.workspace}/src/sum.js' '${s.workspace}/src/mi archivo.txt'`);

    const out = s.exportNow();

    assert.deepEqual(out.deleted, ['src/mi archivo.txt', 'src/sum.js']);
    assert.deepEqual(out.files, []);
    assert.equal(out.truncated, false, 'un borrado no es algo que quedo afuera');
  } finally {
    s.cleanup();
  }
});

test('borrar un directorio entero lista cada archivo sembrado que tenia', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    bash(`rm -rf '${s.workspace}/src'`);

    assert.deepEqual(s.exportNow().deleted, ['src/mi archivo.txt', 'src/sum.js']);
  } finally {
    s.cleanup();
  }
});

test('los borrados no consumen presupuesto de bytes', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    bash(`rm '${s.workspace}/package.json'; printf 'nuevo' > '${s.workspace}/nuevo.txt'`);

    const out = s.exportWith({ maxTotalBytes: 5 });

    assert.deepEqual(out.files.map((f) => f.path), ['nuevo.txt']);
    assert.deepEqual(out.deleted, ['package.json']);
    assert.equal(out.truncated, false);
  } finally {
    s.cleanup();
  }
});

test('lo podado no se reporta como borrado aunque desaparezca', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    // node_modules nunca entro al manifest: borrarlo no es un cambio del PR.
    bash(`rm -rf '${s.workspace}/node_modules'`);

    assert.deepEqual(s.exportNow().deleted, []);
  } finally {
    s.cleanup();
  }
});

test('sin manifest no hay borrados posibles', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    bash(`rm '${s.workspace}/src/sum.js'`);

    assert.deepEqual(parseExportOutput(bash(buildExportScript({}, s.workspace))).deleted, []);
  } finally {
    s.cleanup();
  }
});

// ─── Linea de base fuera del container (ADR 0021) ───────────────────────────

test('la siembra no escribe nada fuera del workspace', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    // Antes el manifest vivia en /tmp, al alcance de un `rm -rf /tmp/*` del
    // agente. Ahora vuelve por stdout y lo guarda el orquestador.
    const afuera = bash(`ls -A '${posix(s.dir)}'`).split('\n').filter(Boolean).sort();
    // `original` es la copia para el diff del Reviewer (ADR 0022).
    assert.deepEqual(afuera, ['original', 'src', 'workspace']);
    const records = s.manifest.toString('utf8').split(String.fromCharCode(0)).filter(Boolean);
    assert.equal(records.length, 3);
    for (const r of records) assert.match(r, /^[0-9a-f]{40}[-x] \S/);
  } finally {
    s.cleanup();
  }
});

test('reescribir un archivo con el mismo contenido no lo exporta', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    bash(`cd '${s.workspace}' && cat src/sum.js > x && mv x src/sum.js`);

    assert.deepEqual(s.exportNow().files, []);
  } finally {
    s.cleanup();
  }
});

test('un cambio no se esconde volviendo atras la fecha del archivo', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    // `touch -d` cambia mtime; el export mira ctime, que no se puede falsear.
    bash(`cd '${s.workspace}' && printf 'cambiado' > src/sum.js && touch -d '2000-01-01' src/sum.js`);

    assert.deepEqual(s.exportNow().files.map((f) => f.path), ['src/sum.js']);
  } finally {
    s.cleanup();
  }
});

test('la hora de la siembra no puede inyectar shell', () => {
  const script = buildExportScript({}, '/workspace', "1'; rm -rf / #");
  assert.doesNotMatch(script, /rm -rf/);
});

test('la copia original queda intacta aunque el agente cambie el workspace', { skip: !hasBash }, () => {
  const s = scenario();
  try {
    bash(`printf 'cambiado' > '${s.workspace}/src/sum.js'`);
    const original = bash(`cat '${posix(s.dir)}/original/src/sum.js'`);
    assert.match(original, /a \+ b/);
    // Y el diff que ve el Reviewer muestra el cambio.
    const diff = spawnSync('bash', ['-c', `diff -uN '${posix(s.dir)}/original/src/sum.js' '${s.workspace}/src/sum.js'`], {
      encoding: 'utf8',
    });
    assert.equal(diff.status, 1);
    assert.match(diff.stdout, /^\+cambiado/m);
  } finally {
    s.cleanup();
  }
});
