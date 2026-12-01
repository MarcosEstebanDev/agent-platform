import type { DateRange, StatusTransition } from '../ticket-calendar.js';
import type { Ticket, TicketDelivery, TicketStatus, TicketKind } from '../ticket.js';
import type { AgentEvent, UsageByModel } from '../agent-runner.js';
import type { TicketHistoryEvent } from '../ticket-history.js';
import type { WorkspaceExport } from './sandbox.port.js';

/**
 * Persistencia del ticket y de la traza de sus corridas.
 * El dominio no sabe que del otro lado hay Postgres.
 */

/**
 * `abandoned` lo escribe el reaper, no la corrida: es el unico outcome que
 * nadie que estuvo ahi puede reportar, justamente porque el proceso murio.
 */
export type RunOutcome =
  | 'completed'
  | 'max_iterations'
  | 'budget_exceeded'
  | 'error'
  | 'abandoned';

export interface AgentRunSummary {
  outcome: RunOutcome;
  iterations: number;
  inputTokens: number;
  outputTokens: number;
  /** Tokens por modelo (backlog #20). Falta en corridas viejas: su costo es estimado. */
  usageByModel?: UsageByModel;
  error?: string;
}

/** Una corrida tal como se la devuelve a un cliente (API, dashboard). */
export interface AgentRunRecord {
  id: string;
  ticketId: string;
  model: string;
  startedAt: Date;
  finishedAt: Date | null;
  heartbeatAt: Date | null;
  outcome: RunOutcome | null;
  iterations: number;
  inputTokens: number;
  outputTokens: number;
  error: string | null;
  usageByModel: UsageByModel | null;
}

export interface AgentEventRecord {
  seq: number;
  type: string;
  payload: unknown;
  at: Date;
}

/**
 * Un evento de la historia del ticket. `id` es creciente y global: sirve de
 * cursor (`after`) igual que `seq` en la traza de una corrida.
 */
export interface TicketEventRecord {
  id: number;
  type: TicketHistoryEvent['type'];
  payload: unknown;
  at: Date;
}

/** Una corrida sin latido reciente: el reaper la va a cerrar. */
export interface StaleRun {
  id: string;
  ticketId: string;
}

/**
 * El trabajo que el agente dejó en el workspace, ya fuera del sandbox.
 *
 * Se guarda aparte de la corrida y no dentro de ella: el dashboard lista
 * corridas todo el tiempo, y arrastrar el contenido de los archivos en cada
 * listado convertiria una lectura barata en una cara.
 */
export interface StoredArtifact extends WorkspaceExport {
  runId: string;
  createdAt: Date;
  /** El commit con que se sembro el sandbox. Null en corridas sin siembra. */
  baseSha: string | null;
}

/**
 * Contrato de historia (ADR 0016): `create`, `transition` y `updateDelivery`
 * registran su evento en `ticket_events` EN LA MISMA TRANSACCION que el
 * cambio. Un caso de uso no puede olvidarse de contarlo, y si el cambio no se
 * aplica (compare-and-set perdido) tampoco queda historia falsa.
 */
/** Lo que hace falta para crear un ticket. Sin `kind`, es un TASK suelto. */
export interface NewTicket {
  title: string;
  task: string;
  kind?: TicketKind;
  /** Hijos de una épica (ADR 0028). */
  parentId?: string;
  dependsOnId?: string;
  /** Quién lo crea, para la auditoría (ADR 0033). */
  createdById?: string;
  /** Su nombre, para la historia ("Ana creó el ticket"). */
  createdByName?: string;
}

export interface TicketRepositoryPort {
  create(input: NewTicket): Promise<Ticket>;
  findById(id: string): Promise<Ticket | null>;
  list(status?: TicketStatus): Promise<Ticket[]>;

  /** Los hijos de una épica, en el orden en que se crearon (ADR 0028). */
  listChildren(parentId: string): Promise<Ticket[]>;
  /** Guarda el plan del Tech Lead (JSON). No cambia el estado. */
  savePlan(id: string, plan: string): Promise<Ticket | null>;
  /** Agrega un evento a la historia sin cambiar el ticket (decisiones sobre el plan). */
  recordHistory(ticketId: string, event: TicketHistoryEvent): Promise<void>;

  /**
   * Los tickets con actividad en el rango (creados antes de `to` y tocados
   * desde `from`), cada uno con sus cambios de estado. Es un superconjunto:
   * qué cae en el calendario lo decide el dominio (`calendarEntries`).
   */
  listActiveBetween(range: DateRange): Promise<
    Array<{ ticket: Ticket; transitions: StatusTransition[] }>
  >;

  /**
   * Cambia el estado verificando que el ticket siga en `expectedFrom`.
   * Es un compare-and-set: si otro proceso lo movió mientras tanto,
   * devuelve null en vez de pisarlo.
   */
  transition(
    id: string,
    expectedFrom: TicketStatus,
    to: TicketStatus,
  ): Promise<Ticket | null>;

  /**
   * Actualiza los campos de entrega (rama, PR, gates) SIN tocar el estado.
   *
   * Va separado de `transition` a proposito: el estado cambia por
   * compare-and-set y estos campos no compiten por nada. Mezclarlos haria que
   * guardar la rama dependiera de ganar una carrera que no existe.
   */
  updateDelivery(id: string, patch: Partial<TicketDelivery>): Promise<Ticket | null>;

  /** El ticket dueño de un PR. Lo usa el webhook, que sólo conoce el número. */
  findByPullRequest(prNumber: number): Promise<Ticket | null>;

  startRun(input: { ticketId: string; model: string }): Promise<{ id: string }>;
  appendEvent(runId: string, seq: number, event: AgentEvent): Promise<void>;
  finishRun(runId: string, summary: AgentRunSummary): Promise<void>;

  /**
   * Marca que la corrida sigue viva. Lo llama el worker cada 30 s.
   *
   * Es lo unico que distingue "trabajando" de "muerto": una corrida legitima
   * puede durar mucho, asi que un timeout fijo cortaria trabajo bueno.
   */
  heartbeat(runId: string): Promise<void>;

  /** Corridas abiertas cuyo ultimo latido es anterior a `deadline`. */
  findStaleRuns(deadline: Date): Promise<StaleRun[]>;

  /**
   * De los ids dados, cuales siguen sin terminar.
   *
   * Lo usa el barrido de sandboxes huerfanos: la base es la unica fuente de
   * verdad sobre si una corrida sigue viva, asi que un worker puede decidir
   * que un container ajeno es basura sin hablar con nadie.
   */
  findOpenRunIds(runIds: string[]): Promise<string[]>;

  /**
   * Persiste el trabajo extraido del sandbox. Idempotente por runId: un
   * reintento de la extraccion pisa el resultado anterior en vez de duplicar.
   */
  saveRunArtifact(
    runId: string,
    artifact: WorkspaceExport,
    meta?: { baseSha?: string | null },
  ): Promise<void>;

  getRunArtifact(runId: string): Promise<StoredArtifact | null>;

  listRuns(ticketId: string): Promise<AgentRunRecord[]>;

  /** Corridas que arrancaron en `[from, to)`: el costo del mes (backlog #20). */
  listRunsStartedBetween(range: DateRange): Promise<AgentRunRecord[]>;

  /** Historia del ticket paginada por `id`. `after` es exclusivo. */
  listTicketEvents(
    ticketId: string,
    options?: { after?: number; limit?: number },
  ): Promise<TicketEventRecord[]>;

  /** Traza paginada por `seq`. `after` es exclusivo. */
  listEvents(
    runId: string,
    options?: { after?: number; limit?: number },
  ): Promise<AgentEventRecord[]>;
}
