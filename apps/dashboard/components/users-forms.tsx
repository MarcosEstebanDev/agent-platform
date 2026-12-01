'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { acceptInvitation, changeRole, inviteUser, type ActionState, type InviteState } from '@/app/actions';
import { ROLE_LABEL, type UserRole } from '@/lib/roles';

const ROLES: UserRole[] = ['TECH_LEAD', 'DEV', 'VIEWER'];

function Submit({ label, busy }: { label: string; busy: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}>
      {pending ? busy : label}
    </button>
  );
}

/** Invitar: el link aparece una sola vez, para copiarlo y pasarlo a mano. */
export function InviteForm() {
  const [state, action] = useActionState<InviteState, FormData>(inviteUser, {});
  return (
    <form action={action} className="panel" style={{ display: 'grid', gap: 8 }}>
      {state.error ? <p className="error-box" style={{ margin: 0 }}>{state.error}</p> : null}
      <div style={{ display: 'flex', gap: 8 }}>
        <input type="email" name="email" placeholder="email@empresa.com" required />
        <select name="role" defaultValue="DEV">
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
        <Submit label="Invitar" busy="Invitando..." />
      </div>
      {state.link ? (
        <div className="demo-box" style={{ margin: 0 }}>
          Pasale este link (vence en 3 días y sirve una sola vez; no se vuelve a mostrar):
          <pre className="task-box" style={{ marginBottom: 0, userSelect: 'all' }}>{state.link}</pre>
        </div>
      ) : null}
    </form>
  );
}

/** Cambia el rol al elegirlo. La API no deja a la organización sin Tech Lead. */
export function RoleSelect({ id, role }: { id: string; role: UserRole }) {
  const [state, action] = useActionState<ActionState, FormData>(changeRole, {});
  return (
    <form action={action} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <input type="hidden" name="id" value={id} />
      <select name="role" defaultValue={role} onChange={(e) => e.currentTarget.form?.requestSubmit()} aria-label="Rol">
        {ROLES.map((r) => (
          <option key={r} value={r}>
            {ROLE_LABEL[r]}
          </option>
        ))}
      </select>
      {state.error ? <span className="card-meta" style={{ color: 'var(--c-fail, #e5484d)' }}>{state.error}</span> : null}
    </form>
  );
}

/** La persona invitada elige su nombre y su contraseña. */
export function AcceptInvitationForm({ token }: { token: string }) {
  const [state, action] = useActionState<ActionState, FormData>(acceptInvitation, {});
  return (
    <form action={action} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <input type="hidden" name="token" value={token} />
      <input name="name" placeholder="Tu nombre" autoComplete="name" required maxLength={80} />
      <input type="password" name="password" placeholder="Contraseña (mínimo 10 caracteres)" autoComplete="new-password" required minLength={10} />
      <input type="password" name="confirm" placeholder="Repetí la contraseña" autoComplete="new-password" required minLength={10} />
      <Submit label="Crear mi cuenta" busy="Creando..." />
      {state.error ? <p className="error-box">{state.error}</p> : null}
    </form>
  );
}
