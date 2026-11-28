import type {
  CheckConclusion,
  CheckRun,
  QualityGatePort,
} from '../../domain/ports/quality-gate.port.js';
import {
  VcsError,
  type CommitFile,
  type PullRequestRef,
  type RepoSnapshot,
  type VcsPort,
} from '../../domain/ports/vcs.port.js';
import { extractFailure } from './job-log.js';

export interface GitHubRestOptions {
  /**
   * PAT fine-grained con Contents y Pull requests en Read and write, y
   * Actions en Read-only para leer los gates (ADR 0014).
   */
  token: string;
  baseUrl?: string;
  /** Inyectable para los tests. */
  fetch?: typeof fetch;
}

/**
 * GitHub por su API REST, sin clonar.
 *
 * La spec 003 proponia el servidor MCP de GitHub para el PR y git para el
 * push. Se fue por la REST para las dos cosas (ADR 0012):
 *
 * - El commit se arma con la Git Data API (tree + commit + ref) a partir de
 *   los archivos de `run_artifacts`. No hay clon, ni directorio temporal, ni
 *   binario de git en el host del worker.
 * - Una sola credencial (el PAT) en vez de PAT para git + OAuth para MCP.
 *
 * El token viaja SOLO en el header Authorization. Nunca en una URL (las URLs
 * terminan en logs) y nunca en un mensaje de error: se tacha aunque GitHub lo
 * devuelva en el cuerpo.
 */
export class GitHubRestAdapter implements VcsPort, QualityGatePort {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: GitHubRestOptions) {
    this.baseUrl = options.baseUrl ?? 'https://api.github.com';
    this.fetchFn = options.fetch ?? fetch;
  }

  async checkAccess(repo: string): Promise<void> {
    await this.request('GET', `/repos/${repo}`);
  }

  /**
   * El repo como tar.gz, en una sola request (ADR 0018).
   *
   * GitHub responde 302 a codeload con una URL firmada: fetch sigue el
   * redirect y no reenvia el Authorization a otro origen. El techo se aplica
   * leyendo el stream, no despues: un repo de un giga no tiene que terminar
   * en memoria para enterarse de que no entraba.
   */
  async fetchSnapshot(
    repo: string,
    ref: string,
    options: { maxBytes?: number } = {},
  ): Promise<RepoSnapshot> {
    const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
    // Primero el sha exacto y despues el tarball DE ESE sha: si se pidiera el
    // tarball por nombre, entre las dos requests la rama podria moverse y el
    // sha guardado no seria el que vio el agente.
    const { sha } = await this.request<{ sha: string }>(
      'GET',
      `/repos/${repo}/commits/${encodeURIComponent(ref)}`,
    );
    const path = `/repos/${repo}/tarball/${sha}`;
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        headers: {
          authorization: `Bearer ${this.options.token}`,
          'x-github-api-version': '2022-11-28',
        },
      });
    } catch (err) {
      throw new VcsError('unavailable', this.redact(`GitHub no respondio: ${String(err)}`));
    }
    if (!res.ok) throw await this.httpError(res, `GET ${path}`);

    const tooLarge = (bytes: number) =>
      new VcsError(
        'too_large',
        `El repo ${repo} en ${ref} pesa mas de ${bytes} bytes comprimido (techo ${maxBytes})`,
      );

    const declared = Number(res.headers.get('content-length') ?? NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel();
      throw tooLarge(declared);
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw tooLarge(total);
        }
        chunks.push(value);
      }
    }

    const archive = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      archive.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ref, sha, archive };
  }

  async commitFiles(input: {
    repo: string;
    branch: string;
    base: string;
    message: string;
    files: CommitFile[];
    deletions?: string[];
    parent?: string;
    createOnly: boolean;
  }): Promise<{ sha: string }> {
    const { repo, branch } = input;

    const existing = await this.findRef(repo, branch);
    if (existing && input.createOnly) {
      throw new VcsError('branch_exists', `La rama ${branch} ya existe en ${repo}`);
    }
    // Lo que alguien pusheo a la rama del ticket despues de sembrar no es del
    // agente, y el agente no lo vio: escribir encima lo borraria.
    if (existing && input.parent && existing !== input.parent) {
      throw new VcsError(
        'diverged',
        `La rama ${branch} se movio (${existing.slice(0, 7)}) desde que se sembro el sandbox ` +
          `(${input.parent.slice(0, 7)}): no se escribe encima de trabajo ajeno`,
      );
    }
    // Con `parent`, el commit se arma sobre lo que vio el agente y no sobre la
    // punta actual de la base: si main se movio, el PR lo muestra como
    // cualquier rama atrasada en vez de pisarlo en silencio.
    const parent = existing ?? input.parent ?? (await this.findRef(repo, input.base));
    if (!parent) {
      throw new VcsError('not_found', `No existe la rama base ${input.base} en ${repo}`);
    }

    const parentCommit = await this.request<{ tree: { sha: string } }>(
      'GET',
      `/repos/${repo}/git/commits/${parent}`,
    );
    // base_tree: los archivos se SUMAN al arbol del padre. Sin esto, el
    // commit tendria solo lo que escribio el agente y borraria el resto.
    const tree = await this.request<{ sha: string }>('POST', `/repos/${repo}/git/trees`, {
      base_tree: parentCommit.tree.sha,
      tree: [
        ...input.files.map((f) => ({
          path: f.path,
          mode: f.executable ? '100755' : '100644',
          type: 'blob',
          content: f.content,
        })),
        // `sha: null` es como la Git Data API borra una entrada del base_tree
        // (ADR 0019). Sin esto, lo que el agente borro sigue en el PR.
        ...(input.deletions ?? []).map((path) => ({
          path,
          mode: '100644',
          type: 'blob',
          sha: null,
        })),
      ],
    });
    const commit = await this.request<{ sha: string }>('POST', `/repos/${repo}/git/commits`, {
      message: input.message,
      tree: tree.sha,
      parents: [parent],
    });

    if (existing) {
      // force: false. Si alguien empujo a la rama mientras tanto, mejor fallar
      // que pisar su trabajo.
      await this.request('PATCH', `/repos/${repo}/git/refs/heads/${branch}`, {
        sha: commit.sha,
        force: false,
      });
    } else {
      try {
        await this.request('POST', `/repos/${repo}/git/refs`, {
          ref: `refs/heads/${branch}`,
          sha: commit.sha,
        });
      } catch (err) {
        // Otro la creo entre la lectura y esta escritura.
        if (err instanceof GitHubHttpError && err.status === 422) {
          throw new VcsError('branch_exists', `La rama ${branch} ya existe en ${repo}`);
        }
        throw err;
      }
    }
    return { sha: commit.sha };
  }

  async findOpenPullRequest(repo: string, branch: string): Promise<PullRequestRef | null> {
    const owner = repo.split('/')[0];
    const params = new URLSearchParams({ head: `${owner}:${branch}`, state: 'open' });
    const prs = await this.request<Array<{ number: number; html_url: string }>>(
      'GET',
      `/repos/${repo}/pulls?${params}`,
    );
    const pr = prs[0];
    return pr ? { number: pr.number, url: pr.html_url } : null;
  }

  async openPullRequest(input: {
    repo: string;
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequestRef> {
    const pr = await this.request<{ number: number; html_url: string }>(
      'POST',
      `/repos/${input.repo}/pulls`,
      { title: input.title, head: input.branch, base: input.base, body: input.body },
    );
    return { number: pr.number, url: pr.html_url };
  }

  /**
   * Los check runs del HEAD del PR.
   *
   * Del HEAD y no de "el PR": en un ciclo de correccion el PR es el mismo y
   * el commit no. Los checks del commit anterior ya no dicen nada.
   */
  async fetchChecks(repo: string, prNumber: number): Promise<CheckRun[]> {
    const pr = await this.request<{ head: { sha: string } }>(
      'GET',
      `/repos/${repo}/pulls/${prNumber}`,
    );
    const sha = pr.head.sha;
    try {
      const res = await this.request<{ check_runs: GitHubCheckRun[] }>(
        'GET',
        `/repos/${repo}/commits/${sha}/check-runs?per_page=100`,
      );
      return res.check_runs.map((c) => ({
        name: c.name,
        status: c.status,
        conclusion: c.conclusion,
        summary: summarize(c.output),
      }));
    } catch (err) {
      // Un PAT fine-grained no puede tener "Checks: read": GitHub no lo ofrece
      // entre sus permisos (es de GitHub Apps). Con ese token la API de checks
      // da 403 siempre.
      // Se cae a los jobs de GitHub Actions, que si son legibles con
      // "Actions: Read-only" (ADR 0014).
      if (err instanceof VcsError && err.kind === 'forbidden') {
        return this.fetchActionsJobs(repo, sha);
      }
      throw err;
    }
  }

  /**
   * Los jobs de GitHub Actions del commit, como checks.
   *
   * En Actions cada job publica un check run con su mismo nombre, asi que el
   * resultado es el mismo que daria `check-runs`, salvo que no se ven checks
   * de apps externas (SonarCloud). Los jobs no traen resumen: para los que
   * fallaron, se saca del log el pedazo con el error real.
   */
  private async fetchActionsJobs(repo: string, sha: string): Promise<CheckRun[]> {
    let runs: { workflow_runs: Array<{ id: number }> };
    try {
      runs = await this.request('GET', `/repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`);
    } catch (err) {
      if (err instanceof VcsError && err.kind === 'forbidden') {
        throw new VcsError(
          'forbidden',
          'Sin permiso para leer CI (403): el token no puede leer check runs (un PAT ' +
            'fine-grained nunca puede) y tampoco tiene "Actions: Read-only" sobre el repo.',
        );
      }
      throw err;
    }

    const checks: CheckRun[] = [];
    for (const run of runs.workflow_runs) {
      const res = await this.request<{ jobs: GitHubJob[] }>(
        'GET',
        `/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`,
      );
      for (const job of res.jobs) {
        const conclusion = job.status === 'completed' ? job.conclusion : null;
        checks.push({
          name: job.name,
          status: jobStatus(job.status),
          conclusion,
          summary: isFailure(conclusion) ? await this.failureFromLog(repo, job.id) : undefined,
        });
      }
    }
    return checks;
  }

  /**
   * El error real de un job, sacado de su log. Best effort: si el log no se
   * puede bajar, el check queda sin resumen. El veredicto ya esta decidido
   * por la conclusion; esto solo mejora el feedback del reintento.
   */
  private async failureFromLog(repo: string, jobId: number): Promise<string | undefined> {
    try {
      // GitHub responde 302 a una URL firmada de otro host. fetch sigue el
      // redirect y no reenvia el Authorization a otro origen.
      const res = await this.fetchFn(`${this.baseUrl}/repos/${repo}/actions/jobs/${jobId}/logs`, {
        headers: {
          authorization: `Bearer ${this.options.token}`,
          'x-github-api-version': '2022-11-28',
        },
      });
      if (!res.ok) return undefined;
      return extractFailure(await res.text()) ?? undefined;
    } catch {
      return undefined;
    }
  }

  // ─── HTTP ─────────────────────────────────────────────────────────────────

  /** El sha de una rama, o null si no existe. */
  private async findRef(repo: string, branch: string): Promise<string | null> {
    try {
      const ref = await this.request<{ object: { sha: string } }>(
        'GET',
        `/repos/${repo}/git/ref/heads/${branch}`,
      );
      return ref.object.sha;
    } catch (err) {
      if (err instanceof VcsError && err.kind === 'not_found') return null;
      throw err;
    }
  }

  private async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.options.token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new VcsError('unavailable', this.redact(`GitHub no respondio: ${String(err)}`));
    }

    if (res.ok) {
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as T;
    }

    throw await this.httpError(res, `${method} ${path.split('?')[0]}`);
  }

  /** Traduce un status de GitHub a un VcsError que el caso de uso sabe decidir. */
  private async httpError(res: Response, where: string): Promise<VcsError> {
    const detail = this.redact(await errorMessage(res));
    switch (res.status) {
      case 401:
        return new VcsError('forbidden', `GitHub rechazo el token (401) en ${where}. ¿Vencio?`);
      case 403:
        return new VcsError(
          'forbidden',
          `Sin permiso (403) en ${where}: ${detail}. Al token le falta ` +
            '"Contents: Read and write" o "Pull requests: Read and write" sobre el repo.',
        );
      case 404:
        return new VcsError('not_found', `No encontrado (404) en ${where}: ${detail}`);
      case 422:
        return new GitHubHttpError(422, `GitHub rechazo la operacion (422) en ${where}: ${detail}`);
      default:
        return new VcsError('unavailable', `GitHub respondio ${res.status} en ${where}: ${detail}`);
    }
  }

  private redact(text: string): string {
    return this.options.token ? text.split(this.options.token).join('***') : text;
  }
}

/** 422 es ambiguo (rama existente, PR duplicado...): lo interpreta quien llama. */
class GitHubHttpError extends VcsError {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super('unavailable', message);
  }
}

interface GitHubCheckRun {
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: CheckConclusion | null;
  output?: { title?: string | null; summary?: string | null };
}

interface GitHubJob {
  id: number;
  name: string;
  /** Actions suma estados que un check run no tiene (waiting, pending...). */
  status: string;
  conclusion: CheckConclusion | null;
}

function isFailure(conclusion: CheckConclusion | null): boolean {
  return conclusion === 'failure' || conclusion === 'timed_out';
}

/** Todo lo que no termino ni esta corriendo es, para el gate, "en cola". */
function jobStatus(status: string): CheckRun['status'] {
  if (status === 'completed') return 'completed';
  if (status === 'in_progress') return 'in_progress';
  return 'queued';
}

function summarize(output: GitHubCheckRun['output']): string | undefined {
  const parts = [output?.title, output?.summary].filter((p): p is string => !!p?.trim());
  return parts.length > 0 ? parts.join(': ') : undefined;
}

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const json = JSON.parse(text) as { message?: string };
    return json.message ?? text.slice(0, 200);
  } catch {
    return text.slice(0, 200);
  }
}
