/**
 * Roles y permisos del lado del dashboard (ADR 0033). Duplicados del dominio
 * a propósito, como el resto de lib/api.ts: son el contrato HTTP. Acá solo
 * deciden qué botones mostrar; quien decide de verdad es la API.
 */
export type UserRole = 'TECH_LEAD' | 'DEV' | 'VIEWER';

export type Permission = 'ticket:create' | 'ticket:run' | 'plan:decide' | 'users:manage';

export interface Viewer {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

const GRANTS: Record<UserRole, readonly Permission[]> = {
  TECH_LEAD: ['ticket:create', 'ticket:run', 'plan:decide', 'users:manage'],
  DEV: ['ticket:create', 'ticket:run'],
  VIEWER: [],
};

export function can(viewer: Viewer | null, permission: Permission): boolean {
  return !!viewer && GRANTS[viewer.role].includes(permission);
}

export const ROLE_LABEL: Record<UserRole, string> = {
  TECH_LEAD: 'Tech Lead',
  DEV: 'Dev',
  VIEWER: 'Viewer',
};
