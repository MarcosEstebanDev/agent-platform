'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { approvePlan, rejectPlan, type ActionState } from '@/app/actions';

function Submit({ label, busy }: { label: string; busy: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}>
      {pending ? busy : label}
    </button>
  );
}

/** Aprobar crea los hijos; rechazar le devuelve el motivo al Tech Lead (ADR 0028). */
export function PlanDecision({ id }: { id: string }) {
  const [approved, approve] = useActionState<ActionState, FormData>(approvePlan, {});
  const [rejected, reject] = useActionState<ActionState, FormData>(rejectPlan, {});
  const error = approved.error ?? rejected.error;

  return (
    <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
      {error ? <p className="error-box" style={{ margin: 0 }}>{error}</p> : null}
      <form action={approve}>
        <input type="hidden" name="id" value={id} />
        <Submit label="Aprobar plan y crear los tickets" busy="Creando tickets..." />
      </form>
      <form action={reject} style={{ display: 'grid', gap: 8 }}>
        <input type="hidden" name="id" value={id} />
        <textarea name="feedback" rows={2} placeholder="Por qué lo rechazás (lo lee el Tech Lead para el plan nuevo)" />
        <Submit label="Rechazar y replanificar" busy="Rechazando..." />
      </form>
    </div>
  );
}
