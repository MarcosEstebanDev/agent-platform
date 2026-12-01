import type { DateRange, StatusTransition } from '../../domain/ticket-calendar.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { AgentEvent, UsageByModel } from '../../domain/agent-runner.js';
import type {
  AgentEventRecord,
  AgentRunRecord,
  AgentRunSummary,
  RunOutcome,
  StaleRun,
  StoredArtifact,
  TicketEventRecord,
  TicketRepositoryPort,
  NewTicket,
} from '../../domain/ports/ticket-repository.port.js';
import { deliveryEvent, type TicketHistoryEvent } from '../../domain/ticket-history.js';
import type {
  SkippedFile,
  WorkspaceExport,
  WorkspaceFile,
} from '../../domain/ports/sandbox.port.js';
import {
  assertTransition,
  type Ticket,
  type TicketDelivery,
  type TicketStatus,
} from '../../domain/ticket.js';

export class PrismaTicketRepository implements TicketRepositoryPort {
  constructor(private readonly prisma: PrismaClient) {}

  async create(input: NewTicket): Promise<Ticket> {
    const { createdByName, ...data } = input;
    return this.prisma.$transaction(async (tx) => {
      const ticket = await tx.ticket.create({ data });
      await record(tx, ticket.id, { type: 'created', title: input.title, ...(createdByName ? { by: createdByName } : {}) });
      return ticket;
    });
  }

  async findById(id: string): Promise<Ticket | null> {
    return this.prisma.ticket.findUnique({ where: { id } });
  }

  async listChildren(parentId: string): Promise<Ticket[]> {
    return this.prisma.ticket.findMany({ where: { parentId }, orderBy: { createdAt: 'asc' } });
  }

  async recordHistory(ticketId: string, event: TicketHistoryEvent): Promise<void> {
    await record(this.prisma, ticketId, event);
  }

  async savePlan(id: string, plan: string): Promise<Ticket | null> {
    const { count } = await this.prisma.ticket.updateMany({ where: { id }, data: { plan } });
    return count === 0 ? null : this.prisma.ticket.findUnique({ where: { id } });
  }

  async listActiveBetween(
    range: DateRange,
  ): Promise<Array<{ ticket: Ticket; transitions: StatusTransition[] }>> {
    // Un ticket cerrado en el rango tiene updatedAt >= el cierre >= from:
    // con esto alcanza para no perder ninguno, sin leer la historia entera.
    const tickets = await this.prisma.ticket.findMany({
      where: { createdAt: { lt: range.to }, updatedAt: { gte: range.from } },
      orderBy: { createdAt: 'asc' },
    });
    if (tickets.length === 0) return [];
    const events = await this.prisma.ticketEvent.findMany({
      where: { ticketId: { in: tickets.map((t) => t.id) }, type: 'status_changed' },
      select: { ticketId: true, payload: true, at: true },
    });
    const byTicket = new Map<string, StatusTransition[]>();
    for (const e of events) {
      const to = (e.payload as { to?: TicketStatus } | null)?.to;
      if (!to) continue;
      const list = byTicket.get(e.ticketId) ?? [];
      list.push({ to, at: e.at });
      byTicket.set(e.ticketId, list);
    }
    return tickets.map((ticket) => ({ ticket, transitions: byTicket.get(ticket.id) ?? [] }));
  }

  async list(status?: TicketStatus): Promise<Ticket[]> {
    return this.prisma.ticket.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Compare-and-set en una sola sentencia SQL: el `status` va en el WHERE,
   * así que si otro worker ya movió el ticket, el UPDATE afecta 0 filas.
   *
   * Un findById + update sería una condición de carrera: dos workers podrían
   * leer ASSIGNED al mismo tiempo y ambos creerse dueños del ticket.
   */
  async transition(
    id: string,
    expectedFrom: TicketStatus,
    to: TicketStatus,
  ): Promise<Ticket | null> {
    // La lista blanca la aplicaba solo el repo de los tests: en producción,
    // un caso de uso con un bug podía hacer una transición prohibida sin que
    // nada lo frenara. Lanza ANTES de tocar la base.
    assertTransition(expectedFrom, to);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.ticket.updateMany({
        where: { id, status: expectedFrom },
        data: { status: to },
      });
      // CAS perdido: no hubo cambio, asi que tampoco hay historia que contar.
      if (count === 0) return null;
      await record(tx, id, { type: 'status_changed', from: expectedFrom, to });
      return tx.ticket.findUnique({ where: { id } });
    });
  }

  async updateDelivery(id: string, patch: Partial<TicketDelivery>): Promise<Ticket | null> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.ticket.updateMany({ where: { id }, data: patch });
      if (count === 0) return null;
      const event = deliveryEvent(patch);
      if (event) await record(tx, id, event);
      return tx.ticket.findUnique({ where: { id } });
    });
  }

  async listTicketEvents(
    ticketId: string,
    options: { after?: number; limit?: number } = {},
  ): Promise<TicketEventRecord[]> {
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
    const rows = await this.prisma.ticketEvent.findMany({
      where: { ticketId, ...(options.after !== undefined && { id: { gt: options.after } }) },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true, type: true, payload: true, at: true },
    });
    return rows as TicketEventRecord[];
  }

  async findByPullRequest(prNumber: number): Promise<Ticket | null> {
    // findFirst y no findUnique: el numero no es unico entre repos. Hoy hay un
    // solo repo configurado; el dia que haya varios, esto suma el repo al WHERE.
    return this.prisma.ticket.findFirst({
      where: { prNumber },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * El primer latido se escribe al crear la corrida, no al primer tick del
   * intervalo. Si no, una corrida que muere en los primeros 30 s queda con
   * `heartbeat_at` en NULL y el reaper no la ve.
   */
  async startRun(input: { ticketId: string; model: string }): Promise<{ id: string }> {
    const run = await this.prisma.agentRun.create({
      data: { ticketId: input.ticketId, model: input.model, heartbeatAt: new Date() },
      select: { id: true },
    });
    return run;
  }

  async appendEvent(runId: string, seq: number, event: AgentEvent): Promise<void> {
    const { type, ...payload } = event;
    await this.prisma.agentEvent.create({
      data: { runId, seq, type, payload: payload as object },
    });
  }

  /**
   * `updateMany` con `finishedAt: null` en el WHERE, no `update`: si el reaper
   * y el worker llegan a la vez, el segundo no pisa el resultado del primero.
   * Una corrida se cierra una sola vez.
   */
  async finishRun(runId: string, summary: AgentRunSummary): Promise<void> {
    await this.prisma.agentRun.updateMany({
      where: { id: runId, finishedAt: null },
      data: {
        finishedAt: new Date(),
        outcome: summary.outcome,
        iterations: summary.iterations,
        inputTokens: summary.inputTokens,
        outputTokens: summary.outputTokens,
        usageByModel: summary.usageByModel ? JSON.stringify(summary.usageByModel) : null,
        error: summary.error ?? null,
      },
    });
  }

  async heartbeat(runId: string): Promise<void> {
    await this.prisma.agentRun.updateMany({
      where: { id: runId, finishedAt: null },
      data: { heartbeatAt: new Date() },
    });
  }

  async findStaleRuns(deadline: Date): Promise<StaleRun[]> {
    return this.prisma.agentRun.findMany({
      where: {
        finishedAt: null,
        // El OR cubre las corridas anteriores a esta migracion, que pueden
        // tener heartbeat_at en NULL: se juzgan por su fecha de inicio.
        OR: [
          { heartbeatAt: { lt: deadline } },
          { heartbeatAt: null, startedAt: { lt: deadline } },
        ],
      },
      select: { id: true, ticketId: true },
    });
  }

  async findOpenRunIds(runIds: string[]): Promise<string[]> {
    if (runIds.length === 0) return [];
    const open = await this.prisma.agentRun.findMany({
      where: { id: { in: runIds }, finishedAt: null },
      select: { id: true },
    });
    return open.map((r) => r.id);
  }

  /**
   * Idempotente por runId: reintentar la extraccion pisa el resultado
   * anterior en vez de acumular versiones a medias.
   */
  async saveRunArtifact(
    runId: string,
    artifact: WorkspaceExport,
    meta: { baseSha?: string | null } = {},
  ): Promise<void> {
    // Prisma exige que una columna `Json` cumpla `InputJsonValue`, que pide
    // index signature; nuestras interfaces del dominio no la tienen aunque
    // serialicen identico. El cast es seguro porque son datos planos: sin
    // Date, sin undefined, sin instancias de clase.
    const data = {
      files: artifact.files as unknown as object,
      skipped: artifact.skipped as unknown as object,
      deleted: artifact.deleted,
      baseSha: meta.baseSha ?? null,
      fileCount: artifact.files.length,
      totalBytes: artifact.totalBytes,
      truncated: artifact.truncated,
    };
    await this.prisma.runArtifact.upsert({
      where: { runId },
      create: { runId, ...data },
      update: data,
    });
  }

  async getRunArtifact(runId: string): Promise<StoredArtifact | null> {
    const row = await this.prisma.runArtifact.findUnique({ where: { runId } });
    if (!row) return null;
    // Prisma devuelve `Json` como unknown: el contrato lo garantiza la
    // escritura, que es la unica que toca estas columnas.
    return {
      runId: row.runId,
      createdAt: row.createdAt,
      files: row.files as unknown as WorkspaceFile[],
      skipped: row.skipped as unknown as SkippedFile[],
      // Las filas de antes de ADR 0019 tienen el default `[]`.
      deleted: (row.deleted as unknown as string[] | null) ?? [],
      totalBytes: row.totalBytes,
      truncated: row.truncated,
      baseSha: row.baseSha,
    };
  }

  async listRunsStartedBetween(range: DateRange): Promise<AgentRunRecord[]> {
    const runs = await this.prisma.agentRun.findMany({
      where: { startedAt: { gte: range.from, lt: range.to } },
      orderBy: { startedAt: 'asc' },
    });
    return runs.map((r) => ({
      ...r,
      outcome: r.outcome as RunOutcome | null,
      usageByModel: parseUsage(r.usageByModel),
    }));
  }

  async listRuns(ticketId: string): Promise<AgentRunRecord[]> {
    const runs = await this.prisma.agentRun.findMany({
      where: { ticketId },
      orderBy: { startedAt: 'desc' },
    });
    return runs.map((r) => ({
      ...r,
      outcome: r.outcome as RunOutcome | null,
      usageByModel: parseUsage(r.usageByModel),
    }));
  }

  async listEvents(
    runId: string,
    options: { after?: number; limit?: number } = {},
  ): Promise<AgentEventRecord[]> {
    // Techo duro: la traza de una corrida larga son cientos de eventos y
    // algunos traen archivos enteros en el payload.
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
    return this.prisma.agentEvent.findMany({
      where: { runId, ...(options.after !== undefined && { seq: { gt: options.after } }) },
      orderBy: { seq: 'asc' },
      take: limit,
      select: { seq: true, type: true, payload: true, at: true },
    });
  }
}

/** Escribe un evento de historia dentro de la transaccion del cambio. */
async function record(
  tx: Prisma.TransactionClient | PrismaClient,
  ticketId: string,
  event: TicketHistoryEvent,
): Promise<void> {
  const { type, ...payload } = event;
  await tx.ticketEvent.create({
    data: { ticketId, type, payload: payload as Prisma.InputJsonValue },
  });
}

/** El uso por modelo guardado como JSON. Null si no hay o si está roto: el costo se estima. */
function parseUsage(json: string | null): UsageByModel | null {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as unknown;
    return typeof value === 'object' && value !== null ? (value as UsageByModel) : null;
  } catch {
    return null;
  }
}
