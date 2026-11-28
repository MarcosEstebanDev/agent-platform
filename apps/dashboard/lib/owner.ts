import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Quién es el dueño del dashboard desplegado. Puro: se prueba sin Next.
 *
 * Sin DASHBOARD_PASSWORD (local) todos son dueños, como siempre. Con ella,
 * el que no entró ve la demo de solo lectura. La cookie no guarda la
 * contraseña: guarda un HMAC de ella, así no viaja ni se puede leer de vuelta.
 * Cambiar la contraseña invalida todas las sesiones.
 */

export const OWNER_COOKIE = 'ap_owner';

/** El valor de la cookie de sesión para esta contraseña. */
export function sessionToken(password: string): string {
  return createHmac('sha256', password).update('agent-platform:owner').digest('base64url');
}

export function isOwner(cookie: string | undefined, password: string | undefined): boolean {
  if (!password) return true;
  if (!cookie) return false;
  return sameSecret(cookie, sessionToken(password));
}

export function passwordMatches(given: string, password: string | undefined): boolean {
  return !!password && sameSecret(given, password);
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
