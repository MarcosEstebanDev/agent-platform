import { StatusBadge } from '@/components/badges';
import { PlanDecision } from '@/components/plan-decision';
import { PlanEditor } from '@/components/plan-editor';
import { formatUsd, type EpicView, type Ticket } from '@/lib/api';

/**
 * La épica (ADR 0028): el plan del Tech Lead y, una vez aprobado, sus hijos
 * con su estado. Los hijos encadenados muestran de quién dependen: su PR sale
 * sobre la rama de esa dependencia.
 */
export function EpicPanel({
  epic,
  view,
  canDecide,
  childCosts = [],
}: {
  epic: Ticket;
  view: EpicView;
  /** Solo un Tech Lead aprueba, edita o rechaza el plan (ADR 0033). */
  canDecide: boolean;
  childCosts?: Array<{ ticketId: string; usd: number }>;
}) {
  const byId = new Map(view.children.map((c) => [c.id, c]));
  const costOf = new Map(childCosts.map((c) => [c.ticketId, c.usd]));
  const done = view.children.filter((c) => c.status === 'DONE').length;

  return (
    <>
      <h2>
        Plan del Tech Lead
        {view.children.length > 0 ? ` · ${done}/${view.children.length} hijos en DONE` : ''}
      </h2>
      {view.plan ? (
        <div className="panel">
          {view.plan.summary ? <p style={{ marginTop: 0 }}>{view.plan.summary}</p> : null}
          {view.children.length > 0 ? (
            <ol>
              {view.children.map((c) => {
                const dep = c.dependsOnId ? byId.get(c.dependsOnId) : undefined;
                return (
                  <li key={c.id} style={{ marginBottom: 8 }}>
                    <a href={`/tickets/${c.id}`}>{c.title}</a> <StatusBadge status={c.status} />
                    {dep ? <span className="card-meta"> · depende de “{dep.title}”</span> : null}
                    {costOf.get(c.id) ? <span className="card-meta"> · {formatUsd(costOf.get(c.id)!)}</span> : null}
                    {c.prUrl ? (
                      <span className="card-meta">
                        {' · '}
                        <a href={c.prUrl} target="_blank" rel="noreferrer">PR #{c.prNumber}</a>
                        {c.baseBranch ? ` sobre ${c.baseBranch}` : ''}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : (
            <ol>
              {view.plan.subtickets.map((s) => (
                <li key={s.key} style={{ marginBottom: 10 }}>
                  <strong>{s.title}</strong>
                  {s.dependsOn ? <span className="card-meta"> · depende del {s.dependsOn}</span> : null}
                  <pre className="task-box" style={{ marginTop: 6 }}>{s.task}</pre>
                </li>
              ))}
            </ol>
          )}
          {canDecide && epic.status === 'PLANNED' ? (
            <>
              <PlanEditor id={epic.id} summary={view.plan.summary} subtickets={view.plan.subtickets} />
              <PlanDecision id={epic.id} />
            </>
          ) : null}
          {!canDecide && epic.status === 'PLANNED' ? (
            <p className="muted">Esperando que un Tech Lead apruebe, edite o rechace el plan.</p>
          ) : null}
        </div>
      ) : (
        <p className="muted">Todavía no hay plan: el Tech Lead lo arma cuando se encola la épica.</p>
      )}
    </>
  );
}
