/**
 * Cliente de la API, tipado a mano.
 *
 * Los tipos estan duplicados respecto del backend a proposito: son el contrato
 * HTTP, no las clases del dominio. Si un dia el dashboard consume otra version
 * de la API, esto cambia sin tocar el orquestador.
 */

import type { CalendarEntry } from './calendar';

export const API_URL = process.env.API_URL ?? 'http://localhost:3000';

export type TicketStatus =
  | 'BACKLOG'
  | 'ASSIGNED'
  | 'IN_PROGRESS'
  | 'PR_OPEN'
  | 'CHECKS_RUNNING'
  | 'CHECKS_PASSED'
  | 'CHANGES_REQUESTED'
  | 'PLANNED'
  | 'DELEGATED'
  | 'DONE'
  | 'FAILED';

export type TicketKind = 'TASK' | 'EPIC';

/**
 * Columnas del tablero. Los cuatro estados del PR van juntos en "En review":
 * nueve columnas no entran en una pantalla, y para quien mira el tablero la
 * pregunta es una sola -¿esta esperando a CI?-. El estado exacto lo dice el
 * badge de cada tarjeta.
 */
export const COLUMNS: ReadonlyArray<{ label: string; statuses: readonly TicketStatus[] }> = [
  { label: 'BACKLOG', statuses: ['BACKLOG'] },
  { label: 'ASSIGNED', statuses: ['ASSIGNED'] },
  { label: 'IN_PROGRESS', statuses: ['IN_PROGRESS'] },
  {
    label: 'EN REVIEW',
    statuses: ['PR_OPEN', 'CHECKS_RUNNING', 'CHECKS_PASSED', 'CHANGES_REQUESTED'],
  },
  // Épicas (ADR 0028): esperando que aprueben el plan, o con hijos trabajando.
  { label: 'ÉPICAS', statuses: ['PLANNED', 'DELEGATED'] },
  { label: 'DONE', statuses: ['DONE'] },
  { label: 'FAILED', statuses: ['FAILED'] },
];

export type RunOutcome =
  | 'completed'
  | 'max_iterations'
  | 'budget_exceeded'
  | 'error'
  | 'abandoned';

export interface Ticket {
  id: string;
  title: string;
  task: string;
  status: TicketStatus;
  kind: TicketKind;
  parentId: string | null;
  dependsOnId: string | null;
  baseBranch: string | null;
  branch: string | null;
  prNumber: number | null;
  prUrl: string | null;
  gateAttempts: number;
  gateFeedback: string | null;
  statusReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRun {
  id: string;
  ticketId: string;
  model: string;
  startedAt: string;
  finishedAt: string | null;
  heartbeatAt: string | null;
  outcome: RunOutcome | null;
  iterations: number;
  inputTokens: number;
  outputTokens: number;
  error: string | null;
}

export interface AgentEventRecord {
  seq: number;
  type:
    | 'text'
    | 'tool_call'
    | 'tool_result'
    | 'tool_call_rejected'
    | 'write_blocked'
    | 'finish_nudged'
    | 'silence_nudged'
    | 'workspace_seeded'
    | 'phase'
    | 'review'
    | 'plan'
    | 'qa_tests'
    | 'qa'
    | 'dependencies_installed'
    | 'artifact'
    | 'done';
  payload: Record<string, unknown>;
  at: string;
}

/**
 * La API caida es un estado normal del dashboard, no una excepcion: el
 * orquestador y el frontend son dos procesos y uno arranca antes que el otro.
 * Por eso se distingue de un error de verdad y la UI la sabe dibujar.
 */
export class ApiUnreachableError extends Error {
  constructor(readonly url: string) {
    super(`No se puede alcanzar la API en ${url}`);
    this.name = 'ApiUnreachableError';
  }
}

async function get<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { cache: 'no-store' });
  } catch {
    throw new ApiUnreachableError(API_URL);
  }
  if (!res.ok) {
    throw new Error(`GET ${path} -> ${res.status}: ${await res.text()}`);
  }
  return res.json() as Promise<T>;
}

export function listTickets(status?: TicketStatus): Promise<Ticket[]> {
  return get<Ticket[]>(`/tickets${status ? `?status=${status}` : ''}`);
}

/** Lo creado o cerrado en `[from, to)`. Ver lib/calendar.ts. */
export function listCalendar(from: string, to: string): Promise<CalendarEntry[]> {
  const q = new URLSearchParams({ from, to });
  return get<CalendarEntry[]>(`/tickets/calendar?${q}`);
}

export function getTicket(id: string): Promise<Ticket> {
  return get<Ticket>(`/tickets/${id}`);
}

export interface PlannedSubticket {
  key: string;
  title: string;
  task: string;
  dependsOn?: string;
}

/** El plan del Tech Lead y los hijos que ya existen (ADR 0028). */
export interface EpicView {
  plan: { summary: string; subtickets: PlannedSubticket[] } | null;
  children: Ticket[];
}

export function getEpic(id: string): Promise<EpicView> {
  return get<EpicView>(`/tickets/${id}/children`);
}

/** Costo en USD a precio de lista (backlog #20, ADR 0032). */
export interface Cost {
  usd: number;
  /** Hay corridas viejas sin desglose por modelo: se estimaron. */
  estimated: boolean;
  unpriced: string[];
}

export interface TicketCost extends Cost {
  runs: Array<{ runId: string; usd: number; estimated: boolean }>;
  children: Array<{ ticketId: string; title: string; usd: number }>;
}

export interface MonthCost extends Cost {
  month: string;
  tickets: Array<{ ticketId: string; title: string; usd: number; runs: number }>;
}

export function getTicketCost(id: string): Promise<TicketCost> {
  return get<TicketCost>(`/tickets/${id}/cost`);
}

export function getMonthCost(month?: string): Promise<MonthCost> {
  return get<MonthCost>(`/costs${month ? `?month=${month}` : ''}`);
}

/** "US$0.0041": con 4 decimales, porque una corrida cuesta centavos. */
export function formatUsd(usd: number): string {
  return `US${usd.toFixed(usd >= 1 ? 2 : 4)}`;
}

/** Cómo se muestra un costo: con "≈" si es estimado y aviso si faltan precios. */
export function costLabel(cost: Cost): string {
  const base = `${cost.estimated ? '≈ ' : ''}${formatUsd(cost.usd)}`;
  return cost.unpriced.length ? `${base} (sin precio: ${cost.unpriced.join(', ')})` : base;
}

export function listRuns(ticketId: string): Promise<AgentRun[]> {
  return get<AgentRun[]>(`/tickets/${ticketId}/runs`);
}

export function listEvents(
  ticketId: string,
  runId: string,
  after?: number,
): Promise<AgentEventRecord[]> {
  const query = after === undefined ? '' : `?after=${after}`;
  return get<AgentEventRecord[]>(`/tickets/${ticketId}/runs/${runId}/events${query}`);
}

/** Un ticket se puede mandar a correr solo desde estos estados. */
export function isRunnable(status: TicketStatus): boolean {
  return status === 'BACKLOG' || status === 'ASSIGNED' || status === 'FAILED';
}

export function tokensOf(run: AgentRun): number {
  return run.inputTokens + run.outputTokens;
}

export function durationOf(run: AgentRun): string {
  const end = run.finishedAt ? new Date(run.finishedAt) : new Date();
  const ms = end.getTime() - new Date(run.startedAt).getTime();
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
