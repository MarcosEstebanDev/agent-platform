import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Actor, Permission } from '../domain/auth.js';

/**
 * Lo que cada ruta de escritura declara (ADR 0033). Sin esto, la ruta queda
 * cerrada: es más seguro olvidarse de abrir que de cerrar.
 */
export const PERMISSION_KEY = 'agent-platform:permission';
export const Requires = (permission: Permission | 'public') => SetMetadata(PERMISSION_KEY, permission);

/** El actor que resolvió el guard: un usuario, la API key, o null. */
export const CurrentActor = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Actor | null => ctx.switchToHttp().getRequest<{ actor?: Actor | null }>().actor ?? null,
);

/** El token del request: `Authorization: Bearer <token>` o `x-api-key`. */
export function presentedToken(headers: Record<string, string | string[] | undefined>): string | undefined {
  const auth = headers.authorization;
  const bearer = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth)?.[1] : undefined;
  const header = headers['x-api-key'];
  return bearer ?? (typeof header === 'string' ? header : undefined);
}
