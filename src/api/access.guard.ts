import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import type { AuthUseCase } from '../application/auth.use-case.js';
import { decideAccess, type Actor, type Permission } from '../domain/auth.js';
import { PERMISSION_KEY, presentedToken } from './access.js';
import { AUTH } from './tokens.js';

/**
 * Guard global (ADR 0033): resuelve quién hace el request y lo compara con el
 * permiso que declara la ruta. Leer sigue siendo público (la demo). La API
 * key es un actor "servicio" con todos los permisos, para scripts.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AUTH) private readonly auth: AuthUseCase,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      method: string;
      headers: Record<string, string | string[] | undefined>;
      actor?: Actor | null;
    }>();
    req.actor = await this.resolve(presentedToken(req.headers));

    const required = this.reflector.getAllAndOverride<Permission | 'public' | undefined>(PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const decision = decideAccess({ method: req.method, required, actor: req.actor });
    if (decision.allow) return true;
    throw decision.status === 401 ? new UnauthorizedException(decision.reason) : new ForbiddenException(decision.reason);
  }

  private async resolve(token: string | undefined): Promise<Actor | null> {
    if (!token) return null;
    const apiKey = process.env.API_KEY;
    if (apiKey && sameSecret(token, apiKey)) return { kind: 'service' };
    return this.auth.resolve(token);
  }
}

/** Comparación en tiempo constante: el tiempo de respuesta no filtra la key. */
function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
