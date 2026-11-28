import { cookies } from 'next/headers';
import { isOwner, OWNER_COOKIE } from './owner';

/** ¿El que mira es el dueño? Solo en el servidor: la cookie es httpOnly. */
export async function viewerIsOwner(): Promise<boolean> {
  const jar = await cookies();
  return isOwner(jar.get(OWNER_COOKIE)?.value, process.env.DASHBOARD_PASSWORD || undefined);
}

/** Hay login configurado (despliegue) o no (local). */
export function loginEnabled(): boolean {
  return !!process.env.DASHBOARD_PASSWORD;
}
