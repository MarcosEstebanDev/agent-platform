import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { SEED_ORIGINAL } from '../../domain/roles.js';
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
import { INSTANCE_LABEL } from './instance.js';
export const RUN_LABEL = 'agent-platform.run';

/** Directorios que nunca son "el trabajo del agente": se podan por nombre, a
 *  cualquier profundidad. */
const DEFAULT_EXCLUDE = ['node_modules', '.git', 'dist', '.next'];

const run = promisify(execFile);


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
   * Instancia de la plataforma dueña del container (ADR 0029). Va como label
   * junto al runId: el janitor de otra instancia no lo toca.
   */
  instance?: string;
  /**
   * `lockfile`: si el repo sembrado trae `package-lock.json`, se instala con
   * red y la red se corta antes del agente (ADR 0020). `off`: no se instala.
   * Default `off`: un sandbox suelto no tiene repo que instalar.
   */
  install?: 'off' | 'lockfile';
  /** Techo de `npm ci`. Default 5 minutos. */
  installTimeoutMs?: number;
  /**
   * Techo de la siembra y del export, que no son comandos del agente y
   * recorren el repo entero. Default 5 minutos.
   */
  workspaceTimeoutMs?: number;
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
  /**
   * Linea de base de la siembra, en la memoria del orquestador y no en el
   * container (ADR 0021). Adentro, el agente la podia borrar con un
   * `rm -rf /tmp/*` y el export pasaba a mandar el repo entero sin un solo
   * borrado. Bytes exactos: una ruta que no es UTF-8 tiene que volver igual.
   * Null = sin siembra.
   */
  private seed: { manifest: Buffer; time: string } | null = null;
  /**
   * El container tiene todavia la red del install (ADR 0020). Mientras sea
   * true, nada de lo que pide el agente se ejecuta: falla cerrado.
   */
  private installNetwork = false;
  private readonly opts: Omit<Required<DockerSandboxOptions>, 'runId' | 'instance'> & {
    runId?: string;
    instance?: string;
  };

  constructor(options: DockerSandboxOptions = {}) {
    this.opts = {
      image: options.image ?? 'node:22-bookworm-slim',
      network: options.network ?? 'none',
      memory: options.memory ?? '2g',
      cpus: options.cpus ?? '2',
      timeoutMs: options.timeoutMs ?? 120_000,
      runId: options.runId,
      instance: options.instance,
      install: options.install ?? 'off',
      installTimeoutMs: options.installTimeoutMs ?? 300_000,
      workspaceTimeoutMs: options.workspaceTimeoutMs ?? 300_000,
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
        ...(this.opts.instance ? ['--label', `${INSTANCE_LABEL}=${this.opts.instance}`] : []),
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
    const r = await this.pipe(
      `mkdir -p "${dir}" && cat > "${path}"`,
      Buffer.from(content, 'utf8'),
      this.opts.timeoutMs,
    );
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
    const r = await this.pipe(buildSeedScript(), Buffer.from(archive), this.opts.workspaceTimeoutMs);
    if (r.code !== 0) {
      throw new Error(`No se pudo sembrar el workspace (exit ${r.code}): ${r.stderr.trim()}`);
    }
    const seeded = parseSeedOutput(r.out);
    this.seed = { manifest: seeded.manifest, time: seeded.time };
    return { files: seeded.files };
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

      // `timeout` adentro y no solo el de execFile: matar el cliente de
      // `docker exec` deja a npm corriendo en el container, reescribiendo
      // node_modules mientras el agente trabaja. El de afuera queda de red.
      const secs = Math.max(1, Math.ceil(this.opts.installTimeoutMs / 1000));
      const r = await this.run(
        `timeout -k 10s ${secs}s npm ci --ignore-scripts --no-audit --no-fund 2>&1`,
        this.opts.installTimeoutMs + 30_000,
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

  /**
   * Corre un script en el container dandole `input` por stdin.
   *
   * Con techo, como `run`: sin el, un `docker exec` colgado bloquea la corrida
   * para siempre, y el latido la sigue mostrando viva al reaper.
   */
  private pipe(
    script: string,
    input: Buffer,
    timeoutMs: number,
  ): Promise<{ code: number; stdout: string; stderr: string; out: Buffer }> {
    const id = this.requireContainer();
    return new Promise((resolve, reject) => {
      const child = spawn('docker', ['exec', '-i', '-w', '/workspace', id, 'bash', '-c', script]);
      // Bytes, no strings por chunk: un caracter multibyte partido entre dos
      // chunks se corrompia al convertir cada uno por separado.
      const outChunks: Buffer[] = [];
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stdout.on('data', (chunk: Buffer) => outChunks.push(chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const out = Buffer.concat(outChunks);
        const stdout = out.toString('utf8');
        if (timedOut) {
          resolve({ code: 124, stdout, out, stderr: `Cancelado por timeout (${timeoutMs} ms)` });
        } else {
          resolve({ code: code ?? 1, stdout, out, stderr });
        }
      });
      // Si el container murio, escribir en stdin tira EPIPE: lo cuenta 'close'.
      child.stdin.on('error', () => {});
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
    // La linea de base entra por stdin: nunca estuvo al alcance del agente.
    // Y con techo propio, no el de un comando del agente: recorrer un repo
    // mediano puede tardar mas que un `npm test`.
    const script = buildExportScript(options, '/workspace', this.seed?.time);
    const r = await this.pipe(script, this.seed?.manifest ?? Buffer.alloc(0), this.opts.workspaceTimeoutMs);
    if (r.code !== 0) {
      throw new Error(`No se pudo exportar el workspace (exit ${r.code}): ${r.stderr}`);
    }
    return parseExportOutput(r.stdout);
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
   * Hora de la siembra (`date +%s.%N` del container). Si esta, la linea de
   * base llega por stdin (`<sha1><modo> <ruta>\0` por archivo) y solo se
   * miran los archivos con ctime posterior (ADR 0021).
   */
  seedTime?: string,
): string {
  const maxFileBytes = options.maxFileBytes ?? 512 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 4 * 1024 * 1024;
  const pruned = pruneArgs(options.exclude ?? DEFAULT_EXCLUDE);
  // Va interpolada al shell: solo digitos y un punto.
  const time = seedTime && /^\d+(\.\d+)?$/.test(seedTime) ? seedTime : undefined;

  // Lo que el agente no toco tiene el ctime de la siembra, y el ctime no se
  // puede falsear sin privilegios: `touch -d` cambia mtime, no ctime, y un
  // `chmod` tambien lo actualiza. Asi el costo es por archivo CAMBIADO, no
  // por archivo del repo. Un archivo reescrito igual se descarta por hash.
  const candidates = time
    ? `find . ${pruned} -type f -newerct '@${time}' -print0 2>/dev/null`
    : `find . ${pruned} -type f -print0 2>/dev/null`;
  const loadBase = time
    ? `while IFS= read -r -d '' rec; do base["\${rec#* }"]="\${rec%% *}"; done`
    : '';
  const unchanged = time
    ? `if [ -n "\${base[$p]+x}" ]; then
        h=$(sha1sum < "$f"); [ "\${h%% *}$m" = "\${base[$p]}" ] && continue
      fi`
    : '';
  // Lo sembrado que ya no existe es un borrado. Sin procesos por archivo:
  // el test es un builtin, y solo se codifica lo que efectivamente falta.
  const deletions = time
    ? `
    for p in "\${!base[@]}"; do
      if [ ! -e "./$p" ] && [ ! -L "./$p" ]; then
        echo "$(printf %s "$p" | base64 -w0) 0 deleted"
      fi
    done`
    : '';

  return `
    cd ${root} 2>/dev/null || exit 0
    declare -A base
    ${loadBase}
    total=0
    while IFS= read -r -d '' f; do
      p="\${f#./}"
      sz=$(stat -c%s "$f" 2>/dev/null || echo 0)
      m=-; [ -x "$f" ] && m=x
      ${unchanged}
      p64=$(printf %s "$p" | base64 -w0)
      if [ "$sz" -gt ${maxFileBytes} ]; then
        echo "$p64 $sz too_large"
      elif [ $((total + sz)) -gt ${maxTotalBytes} ]; then
        echo "$p64 $sz budget"
      else
        total=$((total + sz))
        echo "$p64 $sz ok $m $(base64 -w0 < "$f")"
      fi
    done < <(${candidates})${deletions}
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
 * El script de siembra: abre el tar.gz que llega por stdin y emite la linea
 * de base, `<sha1><modo> <ruta>\0` por archivo, y al final `T <hora>\0`. No
 * la guarda: la guarda el orquestador (ADR 0021).
 *
 * - Un solo `sha1sum` para todo el repo (`xargs -0`), no uno por archivo.
 *   `-z` corta con NUL y no escapa nombres raros; la ruta se toma por
 *   posicion (40 hex + 2 separadores) porque el separador cambia segun la
 *   plataforma (`  ` o ` *`).
 * - El modo (`x` o `-`) va pegado al hash: un `chmod +x` tambien es un cambio,
 *   y un script tiene que llegar al PR ejecutable.
 * - La hora se toma DESPUES de extraer: todo lo sembrado queda con ctime
 *   anterior, y lo que toque el agente, posterior.
 *
 * Se exporta para verificarlo contra un bash real, sin Docker.
 */
export function buildSeedScript(
  root = '/workspace',
  exclude: string[] = DEFAULT_EXCLUDE,
  /**
   * Copia intacta de lo sembrado, para el `show_diff` del Reviewer (ADR
   * 0022). Vive fuera de /workspace: no viaja en el export ni aparece en el
   * arbol. No es una frontera: el Developer con bash la podria tocar, y lo
   * peor que pasa es un diff engañoso, nunca un PR distinto.
   */
  original = SEED_ORIGINAL,
): string {
  return `
    set -e
    mkdir -p ${root}
    tar -xzf - --strip-components=1 -C ${root}
    rm -rf '${original}' && mkdir -p '${original}' && cp -a ${root}/. '${original}/'
    cd ${root}
    find . ${pruneArgs(exclude)} -type f -print0 | xargs -0 -r sha1sum -z |
      while IFS= read -r -d '' line; do
        h="\${line:0:40}"; f="\${line:42}"
        m=-; [ -x "$f" ] && m=x
        printf '%s%s %s\\0' "$h" "$m" "\${f#./}"
      done
    printf 'T %s\\0' "$(date +%s.%N)"
  `;
}

/**
 * Lo sembrado: rutas ordenadas, la linea de base en bytes exactos (vuelve al
 * export tal cual) y la hora de la siembra. Pura.
 */
export function parseSeedOutput(out: Buffer): { files: string[]; manifest: Buffer; time: string } {
  const records: Buffer[] = [];
  let time = '';
  let start = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== 0) continue;
    const rec = out.subarray(start, i);
    start = i + 1;
    if (rec.length === 0) continue;
    if (rec[0] === 0x54 /* T */ && rec[1] === 0x20) {
      time = rec.subarray(2).toString('ascii').trim();
    } else if (rec.indexOf(0x20) === 41) {
      records.push(rec);
    }
  }
  const files = records
    .map((rec) => rec.subarray(42).toString('utf8'))
    .sort((a, b) => a.localeCompare(b));
  const manifest = Buffer.concat(records.flatMap((rec) => [rec, Buffer.from([0])]));
  return { files, manifest, time };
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
    const [p64, rawSize, state, ...rest] = line.trim().split(' ');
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

    // `ok <modo> <contenido>`. El contenido puede faltar: archivo vacio.
    const [mode, body] = rest;
    const buf = Buffer.from(body ?? '', 'base64');
    // Un byte nulo significa binario. Guardarlo como texto lo corromperia en
    // silencio, que es peor que decir que no vino.
    if (buf.includes(0)) {
      skipped.push({ path, bytes, reason: 'binary' });
      continue;
    }

    files.push({
      path,
      content: buf.toString('utf8'),
      bytes,
      ...(mode === 'x' ? { executable: true } : {}),
    });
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
