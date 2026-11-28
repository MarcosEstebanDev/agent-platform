import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import type {
  DependencyInstall,
  ExecResult,
  ExportOptions,
  SandboxPort,
  SeededWorkspace,
  SkippedFile,
  WorkspaceExport,
  WorkspaceFile,
} from '../../domain/ports/sandbox.port.js';

/**
 * Label que marca un container como nuestro y dice de qué corrida es.
 *
 * Es la identidad que permite limpiar huérfanos sin adivinar: filtrar por
 * nombre (`agent-sbx-*`) alcanzaría para encontrarlos, pero no para saber
 * cuáles siguen trabajando.
 */
export const RUN_LABEL = 'agent-platform.run';

/** Directorios que nunca son "el trabajo del agente": se podan por nombre, a
 *  cualquier profundidad. */
const DEFAULT_EXCLUDE = ['node_modules', '.git', 'dist', '.next'];

const run = promisify(execFile);

/**
 * Linea de base de la siembra: un hash por archivo. Vive FUERA de /workspace
 * para que no viaje en el export ni aparezca en el arbol del agente.
 */
export const SEED_MANIFEST = '/tmp/.seed-manifest';

export interface DockerSandboxOptions {
  image?: string;
  /** 'none' aisla el container de la red. Ponelo en 'bridge' si el agente
   *  necesita npm install o salir a internet — y entendé el riesgo. */
  network?: 'none' | 'bridge';
  memory?: string;
  cpus?: string;
  /** Timeout por comando, en milisegundos. */
  timeoutMs?: number;
  /**
   * Corrida dueña del container. Se escribe como label.
   *
   * Sin runId el container NO se etiqueta, y por lo tanto es invisible para
   * el barrido de huérfanos. Es deliberado: un sandbox suelto (`npm run run`)
   * no tiene fila en `agent_runs`, así que nadie puede decidir si sigue
   * trabajando — y lo que la base no puede juzgar, no se barre.
   */
  runId?: string;
  /**
   * `lockfile`: si el repo sembrado trae `package-lock.json`, se instala con
   * red y la red se corta antes del agente (ADR 0020). `off`: no se instala.
   * Default `off`: un sandbox suelto no tiene repo que instalar.
   */
  install?: 'off' | 'lockfile';
  /** Techo de `npm ci`. Default 5 minutos. */
  installTimeoutMs?: number;
}

/** Cuanto de la salida de `npm ci` se guarda si falla. */
const INSTALL_DETAIL_CHARS = 1500;

/**
 * Sandbox sobre Docker local.
 *
 * Todo lo que el agente ejecuta pasa por acá. Es la única frontera entre
 * el modelo y tu máquina, así que los defaults son restrictivos:
 * sin red, memoria y CPU acotadas, y timeout por comando.
 *
 * Nada se ejecuta en la shell del host: siempre execFile con args en array,
 * nunca interpolación de strings en un shell local.
 */
export class DockerSandbox implements SandboxPort {
  private containerId: string | null = null;
  /** Desde que se siembra, el export filtra contra la linea de base. */
  private seeded = false;
  /**
   * El container tiene todavia la red del install (ADR 0020). Mientras sea
   * true, nada de lo que pide el agente se ejecuta: falla cerrado.
   */
  private installNetwork = false;
  private readonly opts: Omit<Required<DockerSandboxOptions>, 'runId'> & {
    runId?: string;
  };

  constructor(options: DockerSandboxOptions = {}) {
    this.opts = {
      image: options.image ?? 'node:22-bookworm-slim',
      network: options.network ?? 'none',
      memory: options.memory ?? '2g',
      cpus: options.cpus ?? '2',
      timeoutMs: options.timeoutMs ?? 120_000,
      runId: options.runId,
      install: options.install ?? 'off',
      installTimeoutMs: options.installTimeoutMs ?? 300_000,
    };
  }

  async start(): Promise<void> {
    if (this.containerId) return;

    try {
      await run('docker', ['version', '--format', '{{.Server.Version}}']);
    } catch {
      throw new Error(
        'No se puede hablar con el daemon de Docker. ¿Está corriendo Docker Desktop?',
      );
    }

    const name = `agent-sbx-${randomUUID().slice(0, 8)}`;
    // Con `none` + install, el container nace con red SOLO para `npm ci`;
    // installDependencies() la corta antes de que el agente ejecute nada.
    const installNetwork = this.opts.network === 'none' && this.opts.install === 'lockfile';
    const network = installNetwork ? 'bridge' : this.opts.network;
    // -w crea el directorio si no existe. `sleep infinity` mantiene vivo el
    // container para poder hacerle exec varias veces.
    const { stdout } = await run(
      'docker',
      [
        'run', '-d', '--rm',
        '--name', name,
        ...(this.opts.runId ? ['--label', `${RUN_LABEL}=${this.opts.runId}`] : []),
        '--network', network,
        '--memory', this.opts.memory,
        '--cpus', this.opts.cpus,
        '-w', '/workspace',
        this.opts.image,
        'sleep', 'infinity',
      ],
      { timeout: 300_000 }, // el primer run puede tener que bajarse la imagen
    );

    this.containerId = stdout.trim();
    this.installNetwork = installNetwork;
  }

  /** Lo que pide el agente. Nunca con la red del install. */
  async exec(command: string): Promise<ExecResult> {
    this.requireIsolated();
    return this.run(command, this.opts.timeoutMs);
  }

  /** Comandos propios del adapter (export, install), con su timeout. */
  private async run(command: string, timeoutMs: number): Promise<ExecResult> {
    const id = this.requireContainer();
    try {
      const { stdout, stderr } = await run(
        'docker',
        ['exec', '-w', '/workspace', id, 'bash', '-c', command],
        { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      );
      return { stdout, stderr, exitCode: 0 };
    } catch (err) {
      // execFile rechaza cuando el exit code no es 0, pero igual trae la salida.
      const e = err as { stdout?: string; stderr?: string; code?: number; killed?: boolean };
      if (e.killed) {
        return {
          stdout: e.stdout ?? '',
          stderr: `Comando cancelado por timeout (${timeoutMs} ms)`,
          exitCode: 124,
        };
      }
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? String(err),
        exitCode: typeof e.code === 'number' ? e.code : 1,
      };
    }
  }

  /** El contenido va por stdin, no como argumento: sin límite de tamaño
   *  y sin problemas de escapeo. */
  async writeFile(path: string, content: string): Promise<void> {
    this.requireIsolated();
    const dir = path.replace(/\/[^/]*$/, '') || '/';
    const r = await this.pipe(`mkdir -p "${dir}" && cat > "${path}"`, Buffer.from(content, 'utf8'));
    if (r.code !== 0) throw new Error(`write_file falló (exit ${r.code}): ${r.stderr}`);
  }

  /**
   * Siembra el workspace con el tar.gz del repo (ADR 0018).
   *
   * El archivo entra por stdin, igual que writeFile: ni credenciales ni red
   * dentro del container. GitHub envuelve todo en un directorio
   * `owner-repo-sha/`, de ahi el --strip-components=1.
   */
  async seedWorkspace(archive: Uint8Array): Promise<SeededWorkspace> {
    const r = await this.pipe(buildSeedScript(), Buffer.from(archive));
    if (r.code !== 0) {
      throw new Error(`No se pudo sembrar el workspace (exit ${r.code}): ${r.stderr.trim()}`);
    }
    this.seeded = true;
    return { files: parseSeedOutput(r.stdout) };
  }

  /**
   * `npm ci` con la red del arranque, y despues la red afuera (ADR 0020).
   *
   * `--ignore-scripts`: los postinstall de terceros son el vector clasico de
   * supply chain, y correrian justo en el unico momento con red.
   *
   * El corte va en `finally`: aunque `npm ci` falle o tarde hasta el timeout,
   * el agente no hereda la red. Y se verifica contra Docker, no se asume: si
   * el container sigue conectado, lanza.
   */
  async installDependencies(): Promise<DependencyInstall> {
    const startedAt = Date.now();
    const offline = this.opts.network === 'none';
    const done = (status: DependencyInstall['status'], detail?: string): DependencyInstall => ({
      status,
      ...(detail ? { detail } : {}),
      durationMs: Date.now() - startedAt,
      offline,
    });

    try {
      if (this.opts.install === 'off') return done('skipped', 'instalacion apagada');
      const lock = await this.run('test -f package-lock.json', 10_000);
      if (lock.exitCode !== 0) return done('skipped', 'sin package-lock.json');

      const r = await this.run(
        'npm ci --ignore-scripts --no-audit --no-fund 2>&1',
        this.opts.installTimeoutMs,
      );
      if (r.exitCode === 0) return done('installed');
      return done('failed', tail(`${r.stdout}\n${r.stderr}`, INSTALL_DETAIL_CHARS));
    } finally {
      if (this.installNetwork) await this.isolate();
    }
  }

  /** Saca la red del install y comprueba que no quede ninguna. */
  private async isolate(): Promise<void> {
    const id = this.requireContainer();
    try {
      await run('docker', ['network', 'disconnect', '--force', 'bridge', id], { timeout: 30_000 });
    } catch {
      // Se decide abajo, mirando el estado real y no el exit code.
    }
    const { stdout } = await run(
      'docker',
      ['inspect', '-f', '{{len .NetworkSettings.Networks}}', id],
      { timeout: 30_000 },
    );
    if (stdout.trim() !== '0') {
      throw new Error(
        'No se pudo dejar el sandbox sin red despues del install; el agente no arranca (ADR 0020).',
      );
    }
    this.installNetwork = false;
  }

  private requireIsolated(): void {
    if (this.installNetwork) {
      throw new Error(
        'El sandbox todavia tiene la red del install: llama a installDependencies() antes (ADR 0020).',
      );
    }
  }

  /** Corre un script en el container dandole `input` por stdin. */
  private pipe(
    script: string,
    input: Buffer,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const id = this.requireContainer();
    return new Promise((resolve, reject) => {
      const child = spawn('docker', ['exec', '-i', '-w', '/workspace', id, 'bash', '-c', script]);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
      child.stdin.end(input);
    });
  }

  async readFile(path: string): Promise<string> {
    const result = await this.exec(`cat "${path}"`);
    if (result.exitCode !== 0) {
      throw new Error(`No se pudo leer ${path}: ${result.stderr}`);
    }
    return result.stdout;
  }

  /**
   * Saca el trabajo del sandbox antes de destruirlo.
   *
   * El container emite una línea por archivo con la forma
   * `<ruta-b64> <bytes> <estado> [contenido-b64]`. La ruta y el contenido van
   * en base64 no por gusto: una ruta con espacios, comillas o un salto de
   * línea rompe cualquier parseo por delimitador, y un archivo con comillas
   * adentro rompe el JSON armado a mano en bash. En base64 no existen
   * caracteres conflictivos, así que el escapeo deja de ser una categoría
   * de bug.
   *
   * Los techos se aplican DENTRO del shell. Si se filtraran del lado de Node,
   * los cientos de megas ya habrían viajado por el pipe y reventado el
   * `maxBuffer` de execFile antes de que nadie pudiera descartarlos.
   */
  async exportFiles(options: ExportOptions = {}): Promise<WorkspaceExport> {
    // El script es nuestro, no del agente: corre aunque el aislamiento haya
    // fallado, porque rescatar el trabajo no ejecuta nada del modelo.
    const result = await this.run(
      buildExportScript(options, '/workspace', this.seeded ? SEED_MANIFEST : undefined),
      this.opts.timeoutMs,
    );
    if (result.exitCode !== 0) {
      throw new Error(`No se pudo exportar el workspace: ${result.stderr}`);
    }
    return parseExportOutput(result.stdout);
  }

  async stop(): Promise<void> {
    if (!this.containerId) return;
    const id = this.containerId;
    this.containerId = null;
    try {
      await run('docker', ['rm', '-f', id], { timeout: 30_000 });
    } catch {
      // El container ya puede haber muerto; no es un error que valga la pena propagar.
    }
  }

  private requireContainer(): string {
    if (!this.containerId) {
      throw new Error('El sandbox no está iniciado. Llamá a start() primero.');
    }
    return this.containerId;
  }
}

/**
 * El script que corre DENTRO del container para sacar el workspace.
 *
 * Emite una linea por archivo: `<ruta-b64> <bytes> <estado> [contenido-b64]`.
 * Con siembra, cada archivo sembrado que ya no existe sale como
 * `<ruta-b64> 0 deleted`.
 *
 * La ruta y el contenido van en base64 no por gusto: una ruta con espacios,
 * comillas o un salto de linea rompe cualquier parseo por delimitador, y un
 * archivo que contenga comillas rompe el JSON armado a mano en bash. En base64
 * no existen caracteres conflictivos, asi que el escapeo deja de ser una
 * categoria de bug.
 *
 * Los techos se aplican ACA, dentro del shell. Filtrar del lado de Node
 * llegaria tarde: los cientos de megas ya habrian viajado por el pipe y
 * reventado el `maxBuffer` de execFile antes de que nadie pudiera
 * descartarlos.
 *
 * Se exporta para poder verificarlo contra un bash real, sin Docker.
 */
export function buildExportScript(
  options: ExportOptions = {},
  root = '/workspace',
  /**
   * Linea de base de la siembra. Si esta, lo que no cambio se saltea ANTES
   * de contar presupuesto: un repo mediano no puede comerse el techo de bytes
   * con archivos que el agente ni toco (ADR 0018).
   */
  manifest?: string,
): string {
  const maxFileBytes = options.maxFileBytes ?? 512 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 4 * 1024 * 1024;
  const pruned = pruneArgs(options.exclude ?? DEFAULT_EXCLUDE);

  // `[ -f ]` y no `[ -s ]`: un repo sin archivos deja un manifest vacio, y
  // ahi todo lo que haya es nuevo.
  const unchanged = manifest
    ? `if [ -f '${manifest}' ] && grep -qxF "$(sha1sum < "$f" | cut -d' ' -f1) $p64" '${manifest}'; then continue; fi`
    : '';

  // Lo sembrado que ya no esta es un borrado (ADR 0019). Va DESPUES del
  // recorrido y sin tocar `total`: un borrado no tiene contenido que viaje.
  // El `x` protege la ruta de que $(...) le coma un salto de linea final.
  const deletions = manifest
    ? `
    if [ -f '${manifest}' ]; then
      while read -r _sha p64; do
        [ -n "$p64" ] || continue
        f="$(printf %s "$p64" | base64 -d; echo x)"
        f="./\${f%x}"
        if [ ! -e "$f" ] && [ ! -L "$f" ]; then echo "$p64 0 deleted"; fi
      done < '${manifest}'
    fi`
    : '';

  return `
    cd ${root} 2>/dev/null || exit 0
    total=0
    find . ${pruned} -type f -print0 2>/dev/null | while IFS= read -r -d '' f; do
      sz=$(stat -c%s "$f" 2>/dev/null || echo 0)
      p64=$(printf %s "\${f#./}" | base64 -w0)
      ${unchanged}
      if [ "$sz" -gt ${maxFileBytes} ]; then
        echo "$p64 $sz too_large"
      elif [ $((total + sz)) -gt ${maxTotalBytes} ]; then
        echo "$p64 $sz budget"
      else
        total=$((total + sz))
        echo "$p64 $sz ok $(base64 -w0 < "$f")"
      fi
    done${deletions}
  `;
}

/**
 * Se poda por NOMBRE de directorio, no por ruta: `-path './node_modules/*'`
 * solo alcanzaria al de la raiz y dejaria entrar los anidados, que es
 * exactamente donde vive el peso.
 *
 * Los patrones vienen de configuracion y no del agente, pero igual se
 * sanean: cualquier cosa fuera de este alfabeto podria cerrar la comilla y
 * seguir escribiendo shell.
 */
function pruneArgs(exclude: string[]): string {
  return exclude
    .map((name) => name.replace(/[^A-Za-z0-9._-]/g, ''))
    .filter(Boolean)
    .map((name) => `-name '${name}' -prune -o`)
    .join(' ');
}

/**
 * El script de siembra: abre el tar.gz que llega por stdin, registra la linea
 * de base y lista lo sembrado (una ruta en base64 por linea, por lo mismo que
 * el export).
 *
 * El manifest guarda `<sha1> <ruta-b64>` y no la salida cruda de sha1sum: esa
 * escapa las rutas raras con barras invertidas, y comparar dos escapeos
 * distintos es la clase de bug que el base64 ya elimino del export.
 *
 * Se exporta para verificarlo contra un bash real, sin Docker.
 */
export function buildSeedScript(
  root = '/workspace',
  manifest = SEED_MANIFEST,
  exclude: string[] = DEFAULT_EXCLUDE,
): string {
  return `
    set -e
    mkdir -p ${root}
    tar -xzf - --strip-components=1 -C ${root}
    cd ${root}
    : > '${manifest}'
    find . ${pruneArgs(exclude)} -type f -print0 | while IFS= read -r -d '' f; do
      p64=$(printf %s "\${f#./}" | base64 -w0)
      echo "$(sha1sum < "$f" | cut -d' ' -f1) $p64" >> '${manifest}'
      echo "$p64"
    done
  `;
}

/** Las rutas sembradas, ordenadas. Pura, como parseExportOutput. */
export function parseSeedOutput(stdout: string): string[] {
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((p64) => Buffer.from(p64, 'base64').toString('utf8'))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Convierte la salida del script en el resultado del puerto.
 *
 * Es una funcion pura a proposito: el riesgo real de la extraccion son las
 * rutas raras (comillas, espacios, acentos, saltos de linea) y los archivos
 * binarios, y todo eso se puede verificar sin container, sin bash y sin
 * sistema de archivos.
 *
 * Detalle conocido: un binario CONSUME presupuesto aunque despues se descarte,
 * porque el shell cuenta los bytes y la deteccion pasa aca. Detectarlo del
 * lado del container costaria una pasada extra por archivo; se prefiere que un
 * workspace lleno de binarios rinda menos texto antes que encarecer el caso
 * normal.
 */
export function parseExportOutput(stdout: string): WorkspaceExport {
  const files: WorkspaceFile[] = [];
  const skipped: SkippedFile[] = [];
  const deleted: string[] = [];
  let totalBytes = 0;

  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const [p64, rawSize, state, body] = line.trim().split(' ');
    if (!p64 || !state) continue;

    const path = Buffer.from(p64, 'base64').toString('utf8');
    const bytes = Number.parseInt(rawSize ?? '0', 10) || 0;

    if (state === 'deleted') {
      deleted.push(path);
      continue;
    }
    if (state === 'too_large' || state === 'budget') {
      skipped.push({ path, bytes, reason: state });
      continue;
    }
    if (state !== 'ok') continue;

    const buf = Buffer.from(body ?? '', 'base64');
    // Un byte nulo significa binario. Guardarlo como texto lo corromperia en
    // silencio, que es peor que decir que no vino.
    if (buf.includes(0)) {
      skipped.push({ path, bytes, reason: 'binary' });
      continue;
    }

    files.push({ path, content: buf.toString('utf8'), bytes });
    totalBytes += bytes;
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  deleted.sort((a, b) => a.localeCompare(b));
  return { files, skipped, totalBytes, truncated: skipped.length > 0, deleted };
}

/** Los ultimos `max` caracteres: en un `npm ci` fallido el error esta al final. */
function tail(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `…${t.slice(-max)}` : t;
}
