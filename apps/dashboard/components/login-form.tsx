'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { login, type ActionState } from '@/app/actions';

function Submit() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}>
      {pending ? 'Entrando...' : 'Entrar'}
    </button>
  );
}

export function LoginForm() {
  const [state, action] = useActionState<ActionState, FormData>(login, {});
  return (
    <form action={action} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <input type="email" name="email" placeholder="Email" autoComplete="username" required />
      <input type="password" name="password" placeholder="Contraseña" autoComplete="current-password" required />
      <Submit />
      {state.error ? <p className="error-box">{state.error}</p> : null}
    </form>
  );
}
