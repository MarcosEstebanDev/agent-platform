import { timingSafeEqual } from 'node:crypto';

/**
 * Quién puede escribir en la API desplegada.
 *
 * Leer es público a propósito: es la demo (tablero, calendario, consolas).
 * Escribir crea tickets que gastan la cuota del LLM y abren PRs con el PAT,
 * así que exige la API key. Pura, para probarla sin Nest.
 */

export type WriteDecision = 'allow' | 'unauthorized' | 'not_configured';

/** Rutas de escritura que se autentican solas: el webhook firma con HMAC. */
const SELF_AUTHENTICATED = new Set(['/webhooks/github']);

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function decideWrite(input: {
  method: string;
  path: string;
  /** `Authorization: Bearer <key>` o `x-api-key`, el que venga. */
  presented: string | undefined;
  apiKey: string | undefined;
  /** En producción, sin API_KEY configurada no se escribe: falla cerrado. */
  production: boolean;
}): WriteDecision {
  if (READ_METHODS.has(input.method.toUpperCase())) return 'allow';
  if (SELF_AUTHENTICATED.has(input.path.split('?')[0]!)) return 'allow';
  if (!input.apiKey) return input.production ? 'not_configured' : 'allow';
  return input.presented !== undefined && sameSecret(input.presented, input.apiKey)
    ? 'allow'
    : 'unauthorized';
}

/** La key que vino en el request, por cualquiera de los dos headers. */
export function presentedKey(headers: Record<string, string | string[] | undefined>): string | undefined {
  const auth = headers.authorization;
  const bearer = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth)?.[1] : undefined;
  const header = headers['x-api-key'];
  return bearer ?? (typeof header === 'string' ? header : undefined);
}

/** Comparación en tiempo constante: el tiempo de respuesta no filtra la key. */
function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
