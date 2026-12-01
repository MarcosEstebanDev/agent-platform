import type { UserRole } from '../domain/auth.js';
import type {
  InvitationRecord,
  SecretsPort,
  UserRecord,
  UserRepositoryPort,
} from '../domain/ports/user-repository.port.js';
import type { DateRange, StatusTransition } from '../domain/ticket-calendar.js';
import type { AgentEvent } from '../domain/agent-runner.js';
import type { LlmPort, LlmResponse } from '../domain/ports/llm.port.js';
import { QueueUnavailableError, type QueuePort } from '../domain/ports/queue.port.js';
import type {
  SandboxContext,
  SandboxFactoryPort,
} from '../domain/ports/sandbox-factory.port.js';
import type {
  ManagedSandbox,
  SandboxJanitorPort,
} from '../domain/ports/sandbox-janitor.port.js';
import type {
  ExecResult,
  ExportOptions,
  DependencyInstall,
  SandboxPort,
  WorkspaceExport,
  SeededWorkspace,
  WorkspaceFile,
} from '../domain/ports/sandbox.port.js';
import type {
  AgentEventRecord,
  AgentRunRecord,
  AgentRunSummary,
  StaleRun,
  StoredArtifact,
  TicketEventRecord,
  TicketRepositoryPort,
  NewTicket,
} from '../domain/ports/ticket-repository.port.js';
import { deliveryEvent, type TicketHistoryEvent } from '../domain/ticket-history.js';
import { OpenPullRequestUseCase } from './open-pull-request.use-case.js';
import type { CheckRun, QualityGatePort } from '../domain/ports/quality-gate.port.js';
import {
  VcsError,
  type CommitFile,
  type RepoSnapshot,
  type PullRequestRef,
  type VcsPort,
} from '../domain/ports/vcs.port.js';
import {
  assertTransition,
  type Ticket,
  type TicketDelivery,
  type TicketStatus,
} from '../domain/ticket.js';

/**
 * Dobles de prueba compartidos.
 *
 * No es un archivo de tests: es lo que hace que los tests corran sin base,
 * sin Docker, sin Redis y sin LLM. Cada doble replica el CONTRATO del puerto
 * real, no una version conveniente de el -- si el doble es mas permisivo que
 * Postgres, los tests pasan y produccion rompe.
 */

interface FakeRun {
  id: string;
  ticketId: string;
  model: string;
  startedAt: Date;
  finishedAt: Date | null;
  heartbeatAt: Date | null;
  summary: AgentRunSummary | null;
}

export class FakeTicketRepository implements TicketRepositoryPort {
  readonly artifacts = new Map<string, StoredArtifact>();
  private readonly tickets = new Map<string, Ticket>();
  private readonly runs = new Map<string, FakeRun>();
  readonly events: Array<{ runId: string; seq: number; event: AgentEvent }> = [];
  readonly finished: Array<{ runId: string; summary: AgentRunSummary }> = [];
  readonly heartbeats: string[] = [];
  /** La historia de los tickets, como `ticket_events` (ADR 0016). */
  readonly history: Array<TicketEventRecord & { ticketId: string }> = [];
  private runCounter = 0;
  private historyCounter = 0;

  constructor(private readonly now: () => number = Date.now) {}

  seed(status: TicketStatus, id = 'T-1', delivery: Partial<TicketDelivery> = {}): Ticket {
    const ticket: Ticket = {
      id,
      title: 'test',
      task: 'hacer algo',
      status,
      kind: 'TASK',
      parentId: null,
      dependsOnId: null,
      baseBranch: null,
      plan: null,
      createdById: null,
      branch: null,
      prNumber: null,
      prUrl: null,
      gateAttempts: 0,
      gateFeedback: null,
      checksStartedAt: null,
      statusReason: null,
      deliveredRunId: null,
      ...delivery,
      createdAt: new Date(this.now()),
      updatedAt: new Date(this.now()),
    };
    this.tickets.set(id, ticket);
    return ticket;
  }

  /** Corrida abierta con un latido en el pasado, para probar el reaper. */
  seedRun(ticketId: string, heartbeatAgoMs: number, id = `RUN-${++this.runCounter}`): FakeRun {
    const run: FakeRun = {
      id,
      ticketId,
      model: 'fake-model',
      startedAt: new Date(this.now() - heartbeatAgoMs),
      finishedAt: null,
      heartbeatAt: new Date(this.now() - heartbeatAgoMs),
      summary: null,
    };
    this.runs.set(id, run);
    return run;
  }

  async create(input: NewTicket): Promise<Ticket> {
    const seeded = this.seed('BACKLOG', `T-${this.tickets.size + 1}`);
    const ticket: Ticket = {
      ...seeded,
      title: input.title,
      task: input.task,
      kind: input.kind ?? 'TASK',
      parentId: input.parentId ?? null,
      dependsOnId: input.dependsOnId ?? null,
      createdById: input.createdById ?? null,
    };
    this.tickets.set(ticket.id, ticket);
    this.record(ticket.id, { type: 'created', title: input.title, ...(input.createdByName ? { by: input.createdByName } : {}) });
    return ticket;
  }

  private record(ticketId: string, event: TicketHistoryEvent): void {
    const { type, ...payload } = event;
    this.history.push({
      id: ++this.historyCounter,
      ticketId,
      type,
      payload,
      at: new Date(this.now()),
    });
  }

  async findById(id: string): Promise<Ticket | null> {
    return this.tickets.get(id) ?? null;
  }

  async listChildren(parentId: string): Promise<Ticket[]> {
    return [...this.tickets.values()].filter((t) => t.parentId === parentId);
  }

  async recordHistory(ticketId: string, event: TicketHistoryEvent): Promise<void> {
    this.record(ticketId, event);
  }

  async savePlan(id: string, plan: string): Promise<Ticket | null> {
    const t = this.tickets.get(id);
    if (!t) return null;
    const next = { ...t, plan, updatedAt: new Date(this.now()) };
    this.tickets.set(id, next);
    return next;
  }

  /** Para los tests: cambia campos sin pasar por la máquina de estados. */
  patch(id: string, fields: Partial<Ticket>): void {
    const t = this.tickets.get(id);
    if (t) this.tickets.set(id, { ...t, ...fields });
  }

  async list(status?: TicketStatus): Promise<Ticket[]> {
    return [...this.tickets.values()].filter((t) => !status || t.status === status);
  }

  async listActiveBetween(
    range: DateRange,
  ): Promise<Array<{ ticket: Ticket; transitions: StatusTransition[] }>> {
    return [...this.tickets.values()]
      .filter((t) => t.createdAt < range.to && t.updatedAt >= range.from)
      .map((ticket) => ({
        ticket,
        transitions: this.history
          .filter((h) => h.ticketId === ticket.id && h.type === 'status_changed')
          .map((h) => ({ to: (h.payload as { to: TicketStatus }).to, at: new Date(h.at) })),
      }));
  }

  /** Mismo contrato que Postgres: compare-and-set, null si no coincide. */
  async transition(
    id: string,
    expectedFrom: TicketStatus,
    to: TicketStatus,
  ): Promise<Ticket | null> {
    const ticket = this.tickets.get(id);
    if (!ticket || ticket.status !== expectedFrom) return null;
    // El doble tambien respeta la maquina de estados: si el use case
    // intentara una transicion ilegal, el test falla aca y no en produccion.
    assertTransition(expectedFrom, to);
    const updated = { ...ticket, status: to, updatedAt: new Date(this.now()) };
    this.tickets.set(id, updated);
    this.record(id, { type: 'status_changed', from: expectedFrom, to });
    return updated;
  }

  async updateDelivery(id: string, patch: Partial<TicketDelivery>): Promise<Ticket | null> {
    const ticket = this.tickets.get(id);
    if (!ticket) return null;
    const updated = { ...ticket, ...patch, updatedAt: new Date(this.now()) };
    this.tickets.set(id, updated);
    const event = deliveryEvent(patch);
    if (event) this.record(id, event);
    return updated;
  }

  async listTicketEvents(
    ticketId: string,
    options: { after?: number; limit?: number } = {},
  ): Promise<TicketEventRecord[]> {
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
    return this.history
      .filter((e) => e.ticketId === ticketId && e.id > (options.after ?? 0))
      .slice(0, limit)
      .map(({ ticketId: _, ...e }) => e);
  }

  async findByPullRequest(prNumber: number): Promise<Ticket | null> {
    return [...this.tickets.values()].find((t) => t.prNumber === prNumber) ?? null;
  }

  async startRun(input: { ticketId: string; model: string }): Promise<{ id: string }> {
    const id = `RUN-${++this.runCounter}`;
    this.runs.set(id, {
      id,
      ticketId: input.ticketId,
      model: input.model,
      startedAt: new Date(this.now()),
      finishedAt: null,
      heartbeatAt: new Date(this.now()),
      summary: null,
    });
    return { id };
  }

  async appendEvent(runId: string, seq: number, event: AgentEvent): Promise<void> {
    this.events.push({ runId, seq, event });
  }

  /** Como el repo real: una corrida se cierra una sola vez. */
  async finishRun(runId: string, summary: AgentRunSummary): Promise<void> {
    const run = this.runs.get(runId);
    if (run && run.finishedAt) return;
    if (run) {
      run.finishedAt = new Date(this.now());
      run.summary = summary;
    }
    this.finished.push({ runId, summary });
  }

  async heartbeat(runId: string): Promise<void> {
    this.heartbeats.push(runId);
    const run = this.runs.get(runId);
    if (run && !run.finishedAt) run.heartbeatAt = new Date(this.now());
  }

  async findStaleRuns(deadline: Date): Promise<StaleRun[]> {
    return [...this.runs.values()]
      .filter((r) => !r.finishedAt)
      .filter((r) => (r.heartbeatAt ?? r.startedAt).getTime() < deadline.getTime())
      .map((r) => ({ id: r.id, ticketId: r.ticketId }));
  }

  async listRunsStartedBetween(range: { from: Date; to: Date }): Promise<AgentRunRecord[]> {
    const ids = [...this.runs.values()]
      .filter((r) => r.startedAt >= range.from && r.startedAt < range.to)
      .map((r) => r.ticketId);
    const all = await Promise.all([...new Set(ids)].map((id) => this.listRuns(id)));
    return all.flat().filter((r) => r.startedAt >= range.from && r.startedAt < range.to);
  }

  async listRuns(ticketId: string): Promise<AgentRunRecord[]> {
    return [...this.runs.values()]
      .filter((r) => r.ticketId === ticketId)
      .map((r) => ({
        id: r.id,
        ticketId: r.ticketId,
        model: r.model,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        heartbeatAt: r.heartbeatAt,
        outcome: r.summary?.outcome ?? null,
        iterations: r.summary?.iterations ?? 0,
        inputTokens: r.summary?.inputTokens ?? 0,
        outputTokens: r.summary?.outputTokens ?? 0,
        error: r.summary?.error ?? null,
        usageByModel: r.summary?.usageByModel ?? null,
      }));
  }

  async findOpenRunIds(runIds: string[]): Promise<string[]> {
    return [...this.runs.values()]
      .filter((r) => runIds.includes(r.id) && r.finishedAt === null)
      .map((r) => r.id);
  }

  async saveRunArtifact(
    runId: string,
    artifact: WorkspaceExport,
    meta: { baseSha?: string | null } = {},
  ): Promise<void> {
    // Igual que el repo real: upsert por runId, no acumulacion.
    this.artifacts.set(runId, {
      ...artifact,
      baseSha: meta.baseSha ?? null,
      runId,
      createdAt: new Date(this.now()),
    });
  }

  async getRunArtifact(runId: string): Promise<StoredArtifact | null> {
    return this.artifacts.get(runId) ?? null;
  }

  async listEvents(
    runId: string,
    options: { after?: number; limit?: number } = {},
  ): Promise<AgentEventRecord[]> {
    return this.events
      .filter((e) => e.runId === runId)
      .filter((e) => options.after === undefined || e.seq > options.after)
      .slice(0, options.limit ?? 200)
      .map(({ seq, event }) => {
        // Igual que el repo real: `type` es columna, no parte del payload.
        const { type, ...payload } = event;
        return { seq, type, payload, at: new Date(this.now()) };
      });
  }
}

export class FakeQueue implements QueuePort {
  readonly enqueued: string[] = [];
  available = true;

  async enqueue(ticketId: string): Promise<{ jobId: string }> {
    if (!this.available) throw new QueueUnavailableError(new Error('redis caido'));
    // Idempotente por ticket, igual que el adapter real con jobId = ticketId.
    if (!this.enqueued.includes(ticketId)) this.enqueued.push(ticketId);
    return { jobId: ticketId };
  }
}

export class FakeLlm implements LlmPort {
  readonly modelName = 'fake-model';
  calls = 0;

  constructor(private readonly scripted: Array<LlmResponse | Error> = []) {}

  async complete(): Promise<LlmResponse> {
    const next = this.scripted[this.calls++] ?? textResponse('sin mas guion');
    if (next instanceof Error) throw next;
    return next;
  }
}

export class FakeSandbox implements SandboxPort {
  started = 0;
  stopped = 0;
  readonly commands: string[] = [];

  /**
   * Lo que "escribio el agente". El test lo configura antes de correr.
   *
   * Arranca con un archivo y no vacio: desde la fase 2, una corrida sin
   * artefacto no puede abrir PR, y los tests del ciclo de vida asumen un
   * agente que hizo algo.
   */
  files: WorkspaceFile[] = [{ path: 'out.txt', content: 'ok', bytes: 2 }];
  /** Archivos sembrados que "borro el agente". */
  deleted: string[] = [];
  /** Para probar que un rescate fallido no tumba la corrida. */
  exportFails?: Error;
  /** Cuantos archivos habia cuando se exporto: prueba el orden extraer->apagar. */
  filesAtExport: number | null = null;
  /** Estado del sandbox al momento de exportar. */
  stoppedAtExport: number | null = null;
  /** Lo que "trae el repo" al sembrar. El test lo configura. */
  seededFiles: string[] = [];
  /** Los archivos con que se sembro, en orden. Vacio si nunca se sembro. */
  readonly seeds: Uint8Array[] = [];
  seedFails?: Error;
  /** Rutas que pidio leer el agente, en orden. */
  readonly reads: string[] = [];
  readonly writes: Array<{ path: string; content: string }> = [];

  async start(): Promise<void> {
    this.started++;
  }
  /** Respuesta a medida para un comando (QA: find, node --test). Sin esto, 'ok'. */
  onExec?: (command: string) => ExecResult | undefined;
  /** Lo que devuelve readFile por ruta. Sin entrada, vacio. */
  readonly contents = new Map<string, string>();

  async exec(command: string): Promise<ExecResult> {
    this.commands.push(command);
    return this.onExec?.(command) ?? { stdout: 'ok', stderr: '', exitCode: 0 };
  }
  async writeFile(path: string, content: string): Promise<void> {
    this.writes.push({ path, content });
  }
  async readFile(path: string): Promise<string> {
    this.reads.push(path);
    return this.contents.get(path) ?? '';
  }
  async seedWorkspace(archive: Uint8Array): Promise<SeededWorkspace> {
    if (this.started === 0) throw new Error('El sandbox no esta iniciado.');
    if (this.seedFails) throw this.seedFails;
    this.seeds.push(archive);
    return { files: [...this.seededFiles] };
  }

  /** Lo que "devuelve" la instalacion. El test lo configura. */
  install: DependencyInstall = { status: 'skipped', durationMs: 0, offline: true };
  installFails?: Error;
  /** Cuantas veces se pidio instalar, y cuantos comandos habia en ese momento. */
  installs = 0;
  commandsAtInstall: number | null = null;

  async installDependencies(): Promise<DependencyInstall> {
    if (this.seeds.length === 0) throw new Error('Se instala sobre un workspace sembrado.');
    this.installs++;
    this.commandsAtInstall = this.commands.length;
    if (this.installFails) throw this.installFails;
    return { ...this.install };
  }

  async exportFiles(_options?: ExportOptions): Promise<WorkspaceExport> {
    // El contrato real: exportar sobre un sandbox no iniciado es un error.
    if (this.started === 0) throw new Error('El sandbox no esta iniciado.');
    this.filesAtExport = this.files.length;
    this.stoppedAtExport = this.stopped;
    if (this.exportFails) throw this.exportFails;
    return {
      files: this.files,
      skipped: [],
      totalBytes: this.files.reduce((sum, f) => sum + f.bytes, 0),
      truncated: false,
      deleted: [...this.deleted],
    };
  }

  async stop(): Promise<void> {
    this.stopped++;
  }
}

export class FakeSandboxFactory implements SandboxFactoryPort {
  readonly created: FakeSandbox[] = [];
  readonly contexts: SandboxContext[] = [];
  /** Se aplica a cada sandbox creado, para preparar el escenario del test. */
  constructor(private readonly prepare?: (sandbox: FakeSandbox) => void) {}

  create(context: SandboxContext): SandboxPort {
    const sandbox = new FakeSandbox();
    this.prepare?.(sandbox);
    this.created.push(sandbox);
    this.contexts.push(context);
    return sandbox;
  }
}

export class FakeSandboxJanitor implements SandboxJanitorPort {
  readonly destroyed: string[] = [];
  constructor(private managed: ManagedSandbox[] = []) {}

  setManaged(managed: ManagedSandbox[]): void {
    this.managed = managed;
  }

  async listManaged(): Promise<ManagedSandbox[]> {
    return this.managed;
  }

  async destroy(containerId: string): Promise<void> {
    this.destroyed.push(containerId);
    this.managed = this.managed.filter((c) => c.containerId !== containerId);
  }
}

/**
 * GitHub de mentira, con el mismo contrato que el adapter real: las ramas
 * existen o no, `createOnly` sobre una existente lanza `branch_exists`, y abrir
 * un PR dos veces sobre la misma rama es un error (GitHub devuelve 422).
 */
export class FakeVcs implements VcsPort {
  /** rama -> commits, en orden. */
  readonly branches = new Map<
    string,
    Array<{ message: string; files: CommitFile[]; deletions: string[]; parent?: string }>
  >();
  readonly pullRequests: Array<PullRequestRef & { branch: string; base?: string; title: string; body: string }> =
    [];
  readonly accessChecks: string[] = [];
  private prCounter = 0;

  /** Falla programada por operacion, para probar cada modo de falla. */
  failAccess?: VcsError;
  failCommit?: VcsError;
  failOpenPr?: VcsError;
  failSnapshot?: VcsError;
  /** Simula que la rama se movio: commitFiles con `parent` lanza diverged. */
  diverge = false;
  /** Refs que se bajaron, en orden. */
  readonly snapshots: string[] = [];

  /** Simula ramas que ya existen en el repo y no son nuestras. */
  seedBranch(branch: string): void {
    this.branches.set(branch, [{ message: 'ajeno', files: [], deletions: [] }]);
  }

  async checkAccess(repo: string): Promise<void> {
    this.accessChecks.push(repo);
    if (this.failAccess) throw this.failAccess;
  }

  async fetchSnapshot(repo: string, ref: string): Promise<RepoSnapshot> {
    this.snapshots.push(ref);
    if (this.failSnapshot) throw this.failSnapshot;
    return { ref, sha: `sha-of-${ref}`, archive: new TextEncoder().encode(`tar:${repo}@${ref}`) };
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
    if (this.failCommit) throw this.failCommit;
    const existing = this.branches.get(input.branch);
    if (existing && input.createOnly) {
      throw new VcsError('branch_exists', `La rama ${input.branch} ya existe`);
    }
    if (existing && input.parent && this.diverge) {
      throw new VcsError('diverged', `La rama ${input.branch} se movio`);
    }
    const commits = existing ?? [];
    commits.push({
      message: input.message,
      files: input.files,
      deletions: input.deletions ?? [],
      ...(input.parent ? { parent: input.parent } : {}),
    });
    this.branches.set(input.branch, commits);
    return { sha: `sha-${input.branch}-${commits.length}` };
  }

  async findOpenPullRequest(_repo: string, branch: string): Promise<PullRequestRef | null> {
    const pr = this.pullRequests.find((p) => p.branch === branch);
    return pr ? { number: pr.number, url: pr.url } : null;
  }

  async openPullRequest(input: {
    repo: string;
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequestRef> {
    if (this.failOpenPr) throw this.failOpenPr;
    if (this.pullRequests.some((p) => p.branch === input.branch)) {
      throw new VcsError('unavailable', `Ya hay un PR abierto desde ${input.branch}`);
    }
    const number = ++this.prCounter + 40;
    const pr = { number, url: `https://github.test/pr/${number}` };
    this.pullRequests.push({ ...pr, branch: input.branch, base: input.base, title: input.title, body: input.body });
    return pr;
  }
}

/** CI de mentira: el test decide que checks devuelve cada PR. */
export class FakeQualityGate implements QualityGatePort {
  readonly checks = new Map<number, CheckRun[]>();
  readonly fetched: number[] = [];
  fail?: Error;

  set(prNumber: number, checks: CheckRun[]): void {
    this.checks.set(prNumber, checks);
  }

  async fetchChecks(_repo: string, prNumber: number): Promise<CheckRun[]> {
    this.fetched.push(prNumber);
    if (this.fail) throw this.fail;
    return this.checks.get(prNumber) ?? [];
  }
}

/** El flujo de PR completo contra GitHub de mentira, listo para inyectar. */
export function deliveryFor(
  tickets: TicketRepositoryPort,
  vcs: VcsPort = new FakeVcs(),
): OpenPullRequestUseCase {
  return new OpenPullRequestUseCase(tickets, vcs, { repo: 'marcos/sandbox', base: 'main' });
}

export function green(name: string): CheckRun {
  return { name, status: 'completed', conclusion: 'success' };
}

export function red(name: string, summary?: string): CheckRun {
  return { name, status: 'completed', conclusion: 'failure', summary };
}

export function textResponse(text: string, tokens = { input: 10, output: 5 }): LlmResponse {
  return { text, toolCalls: [], stopReason: 'stop', usage: tokens };
}

export function toolResponse(
  command: string,
  tokens = { input: 20, output: 8 },
): LlmResponse {
  return {
    text: null,
    toolCalls: [{ id: 'call-1', name: 'bash', arguments: { command } }],
    stopReason: 'tool_calls',
    usage: tokens,
  };
}

// ─── Usuarios (ADR 0033) ────────────────────────────────────────────────────

export class FakeUserRepository implements UserRepositoryPort {
  readonly users = new Map<string, UserRecord>();
  readonly sessions = new Map<string, { userId: string; expiresAt: Date }>();
  readonly invitations = new Map<string, InvitationRecord & { tokenHash: string }>();
  private n = 0;

  async findByEmail(email: string) {
    return [...this.users.values()].find((u) => u.email === email) ?? null;
  }
  async findById(id: string) {
    return this.users.get(id) ?? null;
  }
  async create(input: { organizationId: string; email: string; name: string; role: UserRole; passwordHash: string }) {
    const user: UserRecord = { id: `U-${++this.n}`, failedLogins: 0, lockedUntil: null, createdAt: new Date(), ...input };
    this.users.set(user.id, user);
    return user;
  }
  async list(organizationId: string) {
    return [...this.users.values()].filter((u) => u.organizationId === organizationId);
  }
  async updateRole(id: string, role: UserRole) {
    const u = this.users.get(id);
    if (u) this.users.set(id, { ...u, role });
  }
  async recordFailedLogin(id: string, lockUntil: Date | null) {
    const u = this.users.get(id);
    if (u) this.users.set(id, { ...u, failedLogins: u.failedLogins + 1, lockedUntil: lockUntil ?? u.lockedUntil });
  }
  async resetFailedLogins(id: string) {
    const u = this.users.get(id);
    if (u) this.users.set(id, { ...u, failedLogins: 0, lockedUntil: null });
  }
  async createSession(input: { userId: string; tokenHash: string; expiresAt: Date }) {
    this.sessions.set(input.tokenHash, { userId: input.userId, expiresAt: input.expiresAt });
  }
  async findSession(tokenHash: string) {
    const s = this.sessions.get(tokenHash);
    const user = s && this.users.get(s.userId);
    return s && user ? { expiresAt: s.expiresAt, user } : null;
  }
  async deleteSession(tokenHash: string) {
    this.sessions.delete(tokenHash);
  }
  async createInvitation(input: {
    organizationId: string;
    email: string;
    role: UserRole;
    tokenHash: string;
    invitedById: string | null;
    expiresAt: Date;
  }) {
    const inv = { id: `I-${++this.n}`, acceptedAt: null, ...input };
    this.invitations.set(input.tokenHash, inv);
    return inv;
  }
  async findInvitation(tokenHash: string) {
    return this.invitations.get(tokenHash) ?? null;
  }
  async markInvitationAccepted(id: string) {
    const inv = [...this.invitations.values()].find((i) => i.id === id);
    if (!inv || inv.acceptedAt) return false;
    inv.acceptedAt = new Date();
    return true;
  }
}

/** Secretos de mentira y rápidos: los de verdad se prueban en node-secrets.test.ts. */
export class FakeSecrets implements SecretsPort {
  private n = 0;
  async hashPassword(password: string) {
    return `hash:${password}`;
  }
  async verifyPassword(password: string, hash: string) {
    return hash === `hash:${password}`;
  }
  newToken() {
    return `token-${++this.n}`;
  }
  hashToken(token: string) {
    return `h(${token})`;
  }
}
