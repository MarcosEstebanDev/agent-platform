import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/login-form';
import { loginEnabled, viewerIsOwner } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  // Sin login configurado (local) o ya adentro, no hay nada que hacer acá.
  if (!loginEnabled() || (await viewerIsOwner())) redirect('/');

  return (
    <div className="panel login-box">
      <h1>Entrar</h1>
      <p className="muted" style={{ margin: 0 }}>
        Para crear y correr tickets. Sin entrar, el dashboard es de solo lectura.
      </p>
      <LoginForm />
    </div>
  );
}
