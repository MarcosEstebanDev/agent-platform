/**
 * Quién puede hacer qué (ADR 0033). Dominio puro: sin Nest, sin cookies.
 *
 * Los roles salen de NEGOCIO.md: el Tech Lead decide (aprueba planes, invita
 * gente), el dev trabaja (crea tickets y épicas, encola corridas, revisa los
 * PRs en GitHub) y el viewer mira. Leer sigue siendo público: es la demo.
 */

export type UserRole = 'TECH_LEAD' | 'DEV' | 'VIEWER';

export const ROLES: readonly UserRole[] = ['TECH_LEAD', 'DEV', 'VIEWER'];

export type Permission =
  /** Crear tickets y épicas. Un dev crea épicas, pero no aprueba su plan. */
  | 'ticket:create'
  /** Encolar o reintentar corridas, reintentar un PR, evaluar los gates. */
  | 'ticket:run'
  /** Aprobar, editar o rechazar el plan de una épica: el control del alcance. */
  | 'plan:decide'
  /** Invitar usuarios y cambiar roles. */
  | 'users:manage';

const GRANTS: Record<UserRole, readonly Permission[]> = {
  TECH_LEAD: ['ticket:create', 'ticket:run', 'plan:decide', 'users:manage'],
  DEV: ['ticket:create', 'ticket:run'],
  VIEWER: [],
};

/**
 * Quién hace el request. `service` es la API key: scripts y automatizaciones,
 * con todos los permisos, igual que antes de los usuarios.
 */
export type Actor =
  | { kind: 'user'; id: string; name: string; email: string; role: UserRole; organizationId: string }
  | { kind: 'service' };

export function can(actor: Actor | null, permission: Permission): boolean {
  if (!actor) return false;
  if (actor.kind === 'service') return true;
  return GRANTS[actor.role].includes(permission);
}

/** Cómo se nombra al actor en la historia del ticket ("Marcos aprobó el plan"). */
export function actorName(actor: Actor | null): string {
  if (!actor) return 'alguien';
  return actor.kind === 'service' ? 'la API key' : actor.name;
}

export type AccessDecision =
  | { allow: true }
  | { allow: false; status: 401 | 403; reason: string };

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * La regla de cada request. Leer: público. Escribir: hace falta un actor con
 * el permiso que declara la ruta. Una ruta de escritura que no declara
 * permiso queda cerrada: es más seguro olvidarse de abrir que de cerrar.
 */
export function decideAccess(input: {
  method: string;
  /** El permiso que declara la ruta; `public` para login y aceptar invitaciones. */
  required: Permission | 'public' | undefined;
  actor: Actor | null;
}): AccessDecision {
  if (READ_METHODS.has(input.method.toUpperCase())) return { allow: true };
  if (input.required === 'public') return { allow: true };
  if (!input.actor) return { allow: false, status: 401, reason: 'Hace falta iniciar sesión (o la API key) para escribir' };
  if (input.required === undefined) {
    return { allow: false, status: 403, reason: 'Esta ruta no declara permiso: cerrada por default' };
  }
  if (!can(input.actor, input.required)) {
    return { allow: false, status: 403, reason: `Tu rol no puede hacer esto (${input.required})` };
  }
  return { allow: true };
}

/** Mínimo razonable sin molestar: el largo pesa más que los símbolos. */
export const MIN_PASSWORD_LENGTH = 10;

export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `La contraseña tiene que tener al menos ${MIN_PASSWORD_LENGTH} caracteres`;
  return null;
}

/** Después de estos fallos seguidos, la cuenta se traba un rato. */
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MS = 15 * 60_000;
/** Una sesión dura una semana desde que se inició. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;
/** Una invitación vence en tres días. */
export const INVITATION_TTL_MS = 3 * 24 * 60 * 60_000;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
