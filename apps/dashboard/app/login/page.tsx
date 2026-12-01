import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/login-form';
import { getViewer } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ invitado?: string }> }) {
  if (await getViewer()) redirect('/');
  const { invitado } = await searchParams;

  return (
    <div className="panel login-box">
      <h1>Entrar</h1>
      {invitado ? (
        <p className="demo-box" style={{ margin: 0 }}>
          Listo, tu cuenta está creada. Entrá con tu email y la contraseña que elegiste.
        </p>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          Para crear y correr tickets. Sin entrar, el dashboard es de solo lectura. A la plataforma se
          entra por invitación de un Tech Lead.
        </p>
      )}
      <LoginForm />
    </div>
  );
}
