'use client';

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { editPlan, type ActionState } from '@/app/actions';
import type { PlannedSubticket } from '@/lib/api';

function Save() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}>
      {pending ? 'Guardando...' : 'Guardar cambios al plan'}
    </button>
  );
}

/**
 * Editar el plan antes de aprobarlo (backlog #5): título, tarea, de quién
 * depende, o sacar un subticket. Solo se puede depender de uno anterior: el
 * selector ofrece solo esos, igual que la validación de la API.
 */
export function PlanEditor({ id, summary, subtickets }: { id: string; summary: string; subtickets: PlannedSubticket[] }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<ActionState, FormData>(editPlan, {});

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} style={{ marginTop: 12 }}>
        Editar el plan antes de aprobar
      </button>
    );
  }

  return (
    <form action={action} style={{ display: 'grid', gap: 12, marginTop: 12 }}>
      {state.error ? <p className="error-box" style={{ margin: 0 }}>{state.error}</p> : null}
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="count" value={subtickets.length} />
      <input type="hidden" name="summary" value={summary} />
      {subtickets.map((s, i) => (
        <fieldset key={s.key} className="panel" style={{ display: 'grid', gap: 6 }}>
          <legend className="card-meta">Subticket {s.key}</legend>
          <input type="hidden" name={`sub-${i}-key`} value={s.key} />
          <input name={`sub-${i}-title`} defaultValue={s.title} aria-label="Título" />
          <textarea name={`sub-${i}-task`} defaultValue={s.task} rows={4} aria-label="Tarea" />
          <label className="card-meta" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            Depende de
            <select name={`sub-${i}-dependsOn`} defaultValue={s.dependsOn ?? ''}>
              <option value="">nadie</option>
              {subtickets.slice(0, i).map((prev) => (
                <option key={prev.key} value={prev.key}>
                  {prev.key}: {prev.title}
                </option>
              ))}
            </select>
          </label>
          <label className="card-meta" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" name={`sub-${i}-remove`} /> Sacar este subticket
          </label>
        </fieldset>
      ))}
      <Save />
    </form>
  );
}
