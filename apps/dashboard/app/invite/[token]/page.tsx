import { AcceptInvitationForm } from '@/components/users-forms';

export const dynamic = 'force-dynamic';

/** Aceptar una invitación (ADR 0033). Si el link no sirve, lo dice la API al enviar. */
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <div className="panel login-box">
      <h1>Crear tu cuenta</h1>
      <p className="muted" style={{ margin: 0 }}>
        Un Tech Lead te invitó a agent-platform. Elegí tu nombre y una contraseña.
      </p>
      <AcceptInvitationForm token={token} />
    </div>
  );
}
