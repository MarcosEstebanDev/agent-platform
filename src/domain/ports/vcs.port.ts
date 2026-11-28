/**
 * Puerto de control de versiones: llevar el trabajo del agente a un Pull
 * Request.
 *
 * Todo esto corre del lado del orquestador, con sus credenciales. El sandbox
 * no lo ve ni lo puede pedir (ADR 0010).
 *
 * La spec 003 proponia `createBranch` + `pushBranch` sobre un clon local. El
 * adapter real arma el commit con la API de GitHub, sin clonar, asi que el
 * puerto habla de lo que se quiere (commitear estos archivos en esta rama) y
 * no de como se hace con git (ver ADR 0012).
 */

export interface CommitFile {
  path: string;
  content: string;
  /** `100755` en vez de `100644`. */
  executable?: boolean;
}

/**
 * El repo en un punto dado, empaquetado para sembrar el sandbox (ADR 0018).
 *
 * Es un tar.gz y no una lista de archivos: una sola request trae todo,
 * binarios incluidos, y el que lo abre es el sandbox, no el orquestador.
 */
export interface RepoSnapshot {
  /** Rama o sha desde la que se pidio. */
  ref: string;
  /**
   * El commit exacto que se bajo. Es el padre del commit del agente: si la
   * rama se mueve mientras el agente trabaja, el commit se arma igual sobre
   * lo que el agente vio y no pisa lo nuevo.
   */
  sha: string;
  archive: Uint8Array;
}

export interface PullRequestRef {
  number: number;
  url: string;
}

/**
 * Por que fallo una operacion, en terminos que el caso de uso puede decidir.
 *
 * - `branch_exists`: la rama ya existe y no es nuestra. Se reintenta con sufijo.
 * - `forbidden`: el token no tiene el permiso. Reintentar no lo arregla.
 * - `not_found`: el repo o la rama base no existen, o el token no los ve.
 * - `unavailable`: GitHub fallo o no respondio. Reintentable.
 * - `too_large`: el snapshot pasa el techo. Reintentar no lo achica.
 * - `diverged`: la rama se movio desde que se sembro el sandbox. Escribir
 *   encima pisaria trabajo ajeno; reintentar sin reejecutar da lo mismo.
 */
export type VcsErrorKind =
  | 'diverged'
  | 'branch_exists'
  | 'forbidden'
  | 'not_found'
  | 'unavailable'
  | 'too_large';

export class VcsError extends Error {
  constructor(
    readonly kind: VcsErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'VcsError';
  }
}

export interface VcsPort {
  /**
   * Verifica que el repo exista y sea alcanzable con el token.
   *
   * Corre ANTES de gastar tokens del LLM: descubrir al final de una corrida de
   * diez minutos que el repo estaba mal escrito es la forma cara de enterarse.
   */
  checkAccess(repo: string): Promise<void>;

  /**
   * Baja el repo en `ref` para que el agente trabaje sobre el y no sobre un
   * directorio vacio (spec 006).
   *
   * Corre del lado del orquestador, con sus credenciales: el sandbox recibe
   * el archivo, nunca el token. Si pasa `maxBytes`, lanza
   * `VcsError('too_large')` en vez de devolver medio repo.
   */
  fetchSnapshot(repo: string, ref: string, options?: { maxBytes?: number }): Promise<RepoSnapshot>;

  /**
   * Commitea los archivos en `branch`.
   *
   * Si la rama no existe, la crea desde `base`. Si existe y `createOnly` es
   * true, lanza `VcsError('branch_exists')` en vez de escribir encima de algo
   * que no se sabe de quien es.
   */
  commitFiles(input: {
    repo: string;
    branch: string;
    base: string;
    message: string;
    files: CommitFile[];
    /** Rutas a borrar del arbol del padre (ADR 0019). */
    deletions?: string[];
    /**
     * Commit sobre el que se arma este. Default: la punta de `branch` si
     * existe, o la de `base`. Si `branch` existe y su punta no es `parent`,
     * lanza `VcsError('diverged')`.
     */
    parent?: string;
    createOnly: boolean;
  }): Promise<{ sha: string }>;

  /** El PR abierto desde `branch`, si hay. Es lo que hace idempotente abrirlo. */
  findOpenPullRequest(repo: string, branch: string): Promise<PullRequestRef | null>;

  openPullRequest(input: {
    repo: string;
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequestRef>;
}
