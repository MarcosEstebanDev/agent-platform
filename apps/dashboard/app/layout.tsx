import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { logout } from './actions';
import { can, ROLE_LABEL } from '@/lib/roles';
import { getViewer } from '@/lib/session';
import './globals.css';

export const metadata: Metadata = {
  title: 'agent-platform',
  description: 'Orquestacion de workflows distribuidos con workers LLM',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewer();
  return (
    <html lang="es">
      <body>
        <header className="topbar">
          <a href="/" className="brand">
            agent<span>-platform</span>
          </a>
          <span className="tagline">workers LLM sobre sandboxes efimeros</span>
          <nav className="topnav">
            <a href="/">Tablero</a>
            <a href="/calendar">Calendario</a>
            {can(viewer, 'users:manage') ? <a href="/users">Usuarios</a> : null}
            {viewer ? (
              <>
                <span className="card-meta" title={viewer.email}>
                  {viewer.name} · {ROLE_LABEL[viewer.role]}
                </span>
                <form action={logout}>
                  <button type="submit" className="link-button">
                    Salir
                  </button>
                </form>
              </>
            ) : (
              <a href="/login">Entrar</a>
            )}
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
