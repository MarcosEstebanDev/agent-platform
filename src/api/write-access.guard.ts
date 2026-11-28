import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { decideWrite, presentedKey } from './write-access.js';

/**
 * Guard global: cada request pasa por `decideWrite`. Se lee el entorno en
 * cada request y no al construir, así un test puede cambiarlo.
 */
@Injectable()
export class WriteAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      method: string;
      url: string;
      headers: Record<string, string | string[] | undefined>;
    }>();
    const decision = decideWrite({
      method: req.method,
      path: req.url,
      presented: presentedKey(req.headers),
      apiKey: process.env.API_KEY || undefined,
      production: process.env.NODE_ENV === 'production',
    });
    if (decision === 'unauthorized') {
      throw new UnauthorizedException('Escribir requiere la API key (Authorization: Bearer ...)');
    }
    if (decision === 'not_configured') {
      throw new ForbiddenException('API_KEY no configurada: en producción la API es de solo lectura');
    }
    return true;
  }
}
