import { notFound } from 'next/navigation';
import { StatusBadge } from '@/components/badges';
import { EpicPanel } from '@/components/epic-panel';
import { RunButton } from '@/components/run-button';
import { RunsPanel } from '@/components/runs-panel';
import { TicketConsole } from '@/components/ticket-console';
import {
  ApiUnreachableError,
  costLabel,
  getEpic,
  getTicket,
  getTicketCost,
  isRunnable,
  listRuns,
  type AgentRun,
  type EpicView,
  type Ticket,
  type TicketCost,
} from '@/lib/api';

import { can } from '@/lib/roles';
import { getViewer } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  let ticket: Ticket;
  let runs: AgentRun[] = [];
  let epic: EpicView | null = null;
  let parent: Ticket | null = null;
  let cost: TicketCost | null = null;

  try {
    ticket = await getTicket(id);
    runs = await listRuns(id);
    if (ticket.kind === 'EPIC') epic = await getEpic(id);
    if (ticket.parentId) parent = await getTicket(ticket.parentId);
    // El costo no puede romper la página: si la API vieja no lo tiene, no se muestra.
    cost = await getTicketCost(id).catch(() => null);
  } catch (err) {
    if (err instanceof ApiUnreachableError) {
      return (
        <p className="error-box">
          La API no responde. Levantala con &quot;npm run api&quot;.
        </p>
      );
    }
    // Cualquier otro fallo de lectura aca es, en la practica, un 404.
    notFound();
  }

  const viewer = await getViewer();
  const canRun = can(viewer, 'ticket:run');
  const canDecide = can(viewer, 'plan:decide');
  const enCurso = ticket.status === 'IN_PROGRESS' || ticket.status === 'ASSIGNED';

  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        <a href="/">← tickets</a>
      </p>

      <div className="detail-head">
        <div>
          <h1>
            {ticket.kind === 'EPIC' ? '🧭 ' : ''}
            {ticket.title}
          </h1>
          <p className="card-meta">
            {ticket.kind === 'EPIC' ? 'Épica · ' : ''}
            {ticket.id} · creado {new Date(ticket.createdAt).toLocaleString('es')}
            {cost && cost.runs.length + cost.children.length > 0 ? (
              <>
                {' · '}
                <span title={cost.estimated ? 'Estimado: hay corridas anteriores al desglose por modelo' : 'A precio de lista'}>
                  costo {costLabel(cost)}
                  {ticket.kind === 'EPIC' && cost.children.length ? ' (con los hijos)' : ''}
                </span>
              </>
            ) : null}
            {parent ? (
              <>
                {' · hijo de '}
                <a href={`/tickets/${parent.id}`}>{parent.title}</a>
              </>
            ) : null}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <StatusBadge status={ticket.status} />
          {canRun && isRunnable(ticket.status) && !(epic && epic.children.length > 0) ? (
            <RunButton id={ticket.id} reintento={ticket.status === 'FAILED'} />
          ) : null}
        </div>
      </div>

      {epic ? <EpicPanel epic={ticket} view={epic} canDecide={canDecide} childCosts={cost?.children ?? []} /> : null}

      <h2>Qué está pasando</h2>
      <TicketConsole ticketId={ticket.id} status={ticket.status} />

      {ticket.prUrl || ticket.statusReason ? (
        <>
          <h2>Entrega</h2>
          <p className="card-meta">
            {ticket.prUrl ? (
              <a href={ticket.prUrl} target="_blank" rel="noreferrer">
                PR #{ticket.prNumber}
              </a>
            ) : null}
            {ticket.branch ? ` · ${ticket.branch}` : ''}
            {ticket.gateAttempts > 0 ? ` · ${ticket.gateAttempts} rechazo(s) de CI` : ''}
          </p>
          {ticket.statusReason ? <p className="error-box">{ticket.statusReason}</p> : null}
        </>
      ) : null}

      <h2>Instruccion del agente</h2>
      <pre className="task-box">{ticket.task}</pre>

      {ticket.gateFeedback ? (
        <>
          {/* En una épica el feedback es el motivo del rechazo del plan, no CI (ADR 0028). */}
          <h2>{ticket.kind === 'EPIC' ? 'Motivo del último rechazo del plan' : 'Feedback de CI para el proximo intento'}</h2>
          <pre className="task-box">{ticket.gateFeedback}</pre>
        </>
      ) : null}

      <h2>Corridas</h2>
      <RunsPanel ticketId={ticket.id} runs={runs} live={enCurso} />
    </>
  );
}
