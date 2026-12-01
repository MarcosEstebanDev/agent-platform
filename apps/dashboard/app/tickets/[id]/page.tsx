import { notFound } from 'next/navigation';
import { StatusBadge } from '@/components/badges';
import { EpicPanel } from '@/components/epic-panel';
import { RunButton } from '@/components/run-button';
import { RunsPanel } from '@/components/runs-panel';
import { TicketConsole } from '@/components/ticket-console';
import {
  ApiUnreachableError,
  getEpic,
  getTicket,
  isRunnable,
  listRuns,
  type AgentRun,
  type EpicView,
  type Ticket,
} from '@/lib/api';

import { viewerIsOwner } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  let ticket: Ticket;
  let runs: AgentRun[] = [];
  let epic: EpicView | null = null;
  let parent: Ticket | null = null;

  try {
    ticket = await getTicket(id);
    runs = await listRuns(id);
    if (ticket.kind === 'EPIC') epic = await getEpic(id);
    if (ticket.parentId) parent = await getTicket(ticket.parentId);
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

  const owner = await viewerIsOwner();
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
          {owner && isRunnable(ticket.status) && !(epic && epic.children.length > 0) ? (
            <RunButton id={ticket.id} reintento={ticket.status === 'FAILED'} />
          ) : null}
        </div>
      </div>

      {epic ? <EpicPanel epic={ticket} view={epic} owner={owner} /> : null}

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
