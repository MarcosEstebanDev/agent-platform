import { notFound } from 'next/navigation';
import { InviteForm, RoleSelect } from '@/components/users-forms';
import { API_URL } from '@/lib/api';
import { can, ROLE_LABEL, type UserRole } from '@/lib/roles';
import { getViewer, sessionToken } from '@/lib/session';

export const dynamic = 'force-dynamic';

interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

/** Usuarios de la organización (ADR 0033). Solo para un Tech Lead. */
export default async function UsersPage() {
  const viewer = await getViewer();
  if (!can(viewer, 'users:manage')) notFound();

  const res = await fetch(`${API_URL}/users`, {
    headers: { Authorization: `Bearer ${await sessionToken()}` },
    cache: 'no-store',
  });
  const users = res.ok ? ((await res.json()) as User[]) : [];

  return (
    <>
      <h1>Usuarios</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Tech Lead: aprueba planes e invita · Dev: crea tickets y épicas, corre y revisa PRs · Viewer: mira.
      </p>

      <h2>Invitar</h2>
      <InviteForm />

      <h2>Equipo</h2>
      <div className="panel">
        <table className="users-table">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Email</th>
              <th>Rol</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>
                  {u.name}
                  {u.id === viewer?.id ? <span className="card-meta"> (vos)</span> : null}
                </td>
                <td className="card-meta">{u.email}</td>
                <td>
                  <RoleSelect id={u.id} role={u.role} />
                  <span className="sr-only">{ROLE_LABEL[u.role]}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
