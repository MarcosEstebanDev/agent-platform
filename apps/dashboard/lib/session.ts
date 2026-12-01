import { cookies } from 'next/headers';
import { cache } from 'react';
import { API_URL } from './api';
import type { Viewer } from './roles';

/**
 * La sesión del que mira (ADR 0033). La cookie guarda el token opaco que dio
 * la API en el login; es httpOnly, así que solo el servidor de Next lo ve y
 * lo reenvía como Bearer. Quién es y qué rol tiene lo dice la API.
 */
export const SESSION_COOKIE = 'ap_session';

export async function sessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

/** El usuario logueado, o null (la demo pública). Una consulta por request. */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const token = await sessionToken();
  if (!token) return null;
  try {
    const res = await fetch(`${API_URL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const { user } = (await res.json()) as { user: (Viewer & { kind?: string }) | null };
    return user && user.kind !== 'service' ? user : null;
  } catch {
    return null;
  }
});
