/**
 * Puerto de sandbox: el entorno aislado donde el agente ejecuta.
 *
 * Hoy lo implementa Docker local. Si algún día se usa Managed Agents,
 * el adapter cambia y el loop del agente no se entera.
 *
 * Regla: NADA de lo que el agente pida se ejecuta fuera de este puerto.
 * Es la única frontera entre el modelo y la máquina.
 *
 * Corolario deliberado: acá no hay git. El sandbox ejecuta código no
 * confiable y nada más; clonar, commitear y pushear pasan del lado del
 * orquestador, para que ninguna credencial cruce esta frontera
 * (ver ADR 0010).
 */

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Un archivo que el agente dejó en el workspace. */
export interface WorkspaceFile {
  /** Relativo a la raíz del workspace, sin `./`. */
  path: string;
  content: string;
  bytes: number;
  /** Tiene el bit de ejecucion. Sin esto un script pierde el +x en el PR. */
  executable?: boolean;
}

/**
 * Por qué un archivo quedó afuera. No es ruido: si el trabajo del agente no
 * sobrevive entero, el que mire el PR tiene que poder saber qué falta.
 */
export type SkipReason = 'too_large' | 'binary' | 'budget';

export interface SkippedFile {
  path: string;
  bytes: number;
  reason: SkipReason;
}

export interface ExportOptions {
  /** Techo por archivo. Arriba de esto se omite y se registra. */
  maxFileBytes?: number;
  /** Techo del total. Al agotarse, lo que falta se omite como 'budget'. */
  maxTotalBytes?: number;
  /** Rutas que nunca se exportan (subcadenas). */
  exclude?: string[];
}

export interface WorkspaceExport {
  files: WorkspaceFile[];
  skipped: SkippedFile[];
  totalBytes: number;
  /** `true` si algo quedó afuera. Atajo para no recorrer `skipped`. */
  truncated: boolean;
  /**
   * Archivos sembrados que el agente borró (ADR 0019). Lista aparte y no una
   * marca en `files`: todo lo que lee `files` lo trata como contenido, y un
   * consumidor que se olvide de filtrar commitearía un archivo vacío en vez
   * de borrarlo. Sin siembra siempre viene vacía. No consume presupuesto.
   */
  deleted: string[];
}

/** Lo que quedo en el workspace despues de sembrarlo con el repo. */
export interface SeededWorkspace {
  /**
   * Rutas relativas, ordenadas, podadas con los mismos excludes que el
   * export. Es lo que el agente ve como arbol y lo que la barandilla de
   * `write_file` considera "ya existia".
   */
  files: string[];
}

/**
 * Como quedaron las dependencias antes de que arranque el agente (ADR 0020).
 *
 * - `installed`: habia lockfile y `npm ci` salio bien.
 * - `skipped`: no habia lockfile, o la instalacion esta apagada.
 * - `failed`: `npm ci` fallo. La corrida sigue: puede que la tarea no las
 *   necesite, y si las necesita, lo dicen los gates.
 */
export interface DependencyInstall {
  status: 'installed' | 'skipped' | 'failed';
  /** Cola de la salida si fallo, o por que se salteo. Sin secretos: no hay. */
  detail?: string;
  durationMs: number;
  /** `true` si el agente va a trabajar sin red. Es lo que se le cuenta. */
  offline: boolean;
}

export interface SandboxPort {
  /** Levanta el entorno. Idempotente. */
  start(): Promise<void>;

  /** Ejecuta un comando de shell dentro del sandbox. */
  exec(command: string): Promise<ExecResult>;

  /** Escribe un archivo. Crea los directorios padre. */
  writeFile(path: string, content: string): Promise<void>;

  readFile(path: string): Promise<string>;

  /**
   * Siembra el workspace con un snapshot del repo (tar.gz) y registra la
   * linea de base: desde ahi, `exportFiles` devuelve solo lo nuevo o
   * modificado (ADR 0018). Sin siembra, exporta todo como antes.
   */
  seedWorkspace(archive: Uint8Array): Promise<SeededWorkspace>;

  /**
   * Instala las dependencias del repo sembrado y deja el sandbox sin red
   * (ADR 0020). Va despues de `seedWorkspace` y antes de que el agente
   * ejecute cualquier cosa.
   *
   * Contrato de seguridad: si el sandbox tuvo red para instalar y no se la
   * puede sacar, LANZA. Un agente nunca arranca con la red del install.
   */
  installDependencies(): Promise<DependencyInstall>;

  /**
   * Saca el trabajo del sandbox antes de destruirlo.
   *
   * Existe porque `stop()` es irreversible: sin esto, lo que el agente
   * escribió muere con el container y no hay nada que poner en un PR.
   * Los techos son parte del contrato — un agente puede dejar un
   * `node_modules` de cientos de megas, y exportar sin límite es una forma
   * prolija de tumbar el worker.
   */
  exportFiles(options?: ExportOptions): Promise<WorkspaceExport>;

  /** Destruye el entorno. Debe ser seguro llamarlo dos veces. */
  stop(): Promise<void>;
}
