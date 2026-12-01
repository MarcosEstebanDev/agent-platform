import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  GoneException,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthResult, AuthUseCase } from '../application/auth.use-case.js';
import { ROLES, type Actor, type UserRole } from '../domain/auth.js';
import { CurrentActor, presentedToken, Requires } from './access.js';
import { AUTH } from './tokens.js';

/** Login, sesión, invitaciones y roles (ADR 0033). */
@Controller()
export class AuthController {
  constructor(@Inject(AUTH) private readonly auth: AuthUseCase) {}

  @Post('auth/login')
  @Requires('public')
  @HttpCode(200)
  async login(@Body() body: { email?: unknown; password?: unknown }) {
    if (typeof body?.email !== 'string' || typeof body?.password !== 'string') {
      throw new BadRequestException('Se requieren email y password');
    }
    const r = await this.auth.login(body.email, body.password);
    if (!r.ok) throw new UnauthorizedException(r.detail);
    return r.value;
  }

  @Post('auth/logout')
  @Requires('public')
  @HttpCode(204)
  async logout(@Req() req: { headers: Record<string, string | string[] | undefined> }) {
    const token = presentedToken(req.headers);
    if (token) await this.auth.logout(token);
  }

  /** Quién soy. Null si no hay sesión: la demo pública no es un error. */
  @Get('auth/me')
  me(@CurrentActor() actor: Actor | null) {
    if (!actor) return { user: null };
    if (actor.kind === 'service') return { user: { kind: 'service', name: 'API key', role: 'TECH_LEAD' } };
    const { id, name, email, role, organizationId } = actor;
    return { user: { id, name, email, role, organizationId } };
  }

  @Post('auth/invitations')
  @Requires('users:manage')
  async invite(@CurrentActor() actor: Actor | null, @Body() body: { email?: unknown; role?: unknown }) {
    return unwrap(await this.auth.invite(actor, String(body?.email ?? ''), parseRole(body?.role)));
  }

  @Post('auth/invitations/accept')
  @Requires('public')
  async accept(@Body() body: { token?: unknown; name?: unknown; password?: unknown }) {
    return unwrap(
      await this.auth.acceptInvitation(String(body?.token ?? ''), String(body?.name ?? ''), String(body?.password ?? '')),
    );
  }

  @Get('users')
  async list(@CurrentActor() actor: Actor | null) {
    return unwrap(await this.auth.listUsers(actor));
  }

  @Post('users/:id/role')
  @Requires('users:manage')
  async changeRole(@CurrentActor() actor: Actor | null, @Param('id') id: string, @Body() body: { role?: unknown }) {
    return unwrap(await this.auth.changeRole(actor, id, parseRole(body?.role)));
  }
}

function parseRole(role: unknown): UserRole {
  if (typeof role === 'string' && (ROLES as readonly string[]).includes(role)) return role as UserRole;
  throw new BadRequestException(`role tiene que ser ${ROLES.join(', ')}`);
}

function unwrap<T>(r: AuthResult<T>): T {
  if (r.ok) return r.value;
  switch (r.reason) {
    case 'forbidden':
      throw new ForbiddenException(r.detail);
    case 'not_found':
      throw new NotFoundException(r.detail);
    case 'expired':
      throw new GoneException(r.detail);
    case 'conflict':
      throw new ConflictException(r.detail);
    case 'invalid_credentials':
    case 'locked':
      throw new UnauthorizedException(r.detail);
    default:
      throw new BadRequestException(r.detail);
  }
}
