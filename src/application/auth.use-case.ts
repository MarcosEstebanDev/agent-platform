import {
  can,
  INVITATION_TTL_MS,
  isEmail,
  LOCKOUT_MS,
  MAX_FAILED_LOGINS,
  normalizeEmail,
  passwordProblem,
  ROLES,
  SESSION_TTL_MS,
  type Actor,
  type UserRole,
} from '../domain/auth.js';
import type { SecretsPort, UserRecord, UserRepositoryPort } from '../domain/ports/user-repository.port.js';

/**
 * Login, sesiones, invitaciones y roles (ADR 0033). Sin registro abierto:
 * a la plataforma se entra porque un Tech Lead te invitó.
 */

export type AuthResult<T> = { ok: true; value: T } | { ok: false; reason: AuthFailure; detail: string };

export type AuthFailure = 'invalid_credentials' | 'locked' | 'forbidden' | 'invalid' | 'not_found' | 'expired' | 'conflict';

/** Lo que se muestra de un usuario: nunca el hash ni los contadores de login. */
export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  organizationId: string;
}

export class AuthUseCase {
  constructor(
    private readonly users: UserRepositoryPort,
    private readonly secrets: SecretsPort,
    private readonly now: () => number = Date.now,
  ) {}

  async login(email: string, password: string): Promise<AuthResult<{ token: string; user: PublicUser; expiresAt: Date }>> {
    // Mismo mensaje para "no existe" y "contraseña mal": no se confirma qué emails tienen cuenta.
    const fail = { ok: false as const, reason: 'invalid_credentials' as const, detail: 'Email o contraseña incorrectos' };
    const user = await this.users.findByEmail(normalizeEmail(email));
    if (!user) return fail;
    if (user.lockedUntil && user.lockedUntil.getTime() > this.now()) {
      return { ok: false, reason: 'locked', detail: 'Demasiados intentos fallidos: probá de nuevo en unos minutos' };
    }
    if (!(await this.secrets.verifyPassword(password, user.passwordHash))) {
      const reachesLimit = user.failedLogins + 1 >= MAX_FAILED_LOGINS;
      await this.users.recordFailedLogin(user.id, reachesLimit ? new Date(this.now() + LOCKOUT_MS) : null);
      return fail;
    }
    if (user.failedLogins > 0 || user.lockedUntil) await this.users.resetFailedLogins(user.id);
    const token = this.secrets.newToken();
    const expiresAt = new Date(this.now() + SESSION_TTL_MS);
    await this.users.createSession({ userId: user.id, tokenHash: this.secrets.hashToken(token), expiresAt });
    return { ok: true, value: { token, user: toPublic(user), expiresAt } };
  }

  async logout(token: string): Promise<void> {
    await this.users.deleteSession(this.secrets.hashToken(token));
  }

  /** El actor de un token de sesión, o null si no existe o venció. */
  async resolve(token: string): Promise<Actor | null> {
    const session = await this.users.findSession(this.secrets.hashToken(token));
    if (!session || session.expiresAt.getTime() <= this.now()) return null;
    const u = session.user;
    return { kind: 'user', id: u.id, name: u.name, email: u.email, role: u.role, organizationId: u.organizationId };
  }

  /**
   * Un Tech Lead invita. Devuelve el token del link UNA vez: se guarda solo su
   * hash. Sin servicio de mail, el Tech Lead le pasa el link a la persona.
   */
  async invite(actor: Actor | null, email: string, role: UserRole): Promise<AuthResult<{ token: string; expiresAt: Date }>> {
    if (!can(actor, 'users:manage')) return { ok: false, reason: 'forbidden', detail: 'Solo un Tech Lead invita' };
    const normalized = normalizeEmail(email);
    if (!isEmail(normalized)) return { ok: false, reason: 'invalid', detail: 'Email inválido' };
    if (!ROLES.includes(role)) return { ok: false, reason: 'invalid', detail: 'Rol inválido' };
    if (await this.users.findByEmail(normalized)) return { ok: false, reason: 'conflict', detail: 'Ese email ya tiene cuenta' };
    const token = this.secrets.newToken();
    const expiresAt = new Date(this.now() + INVITATION_TTL_MS);
    await this.users.createInvitation({
      organizationId: actor?.kind === 'user' ? actor.organizationId : 'default',
      email: normalized,
      role,
      tokenHash: this.secrets.hashToken(token),
      invitedById: actor?.kind === 'user' ? actor.id : null,
      expiresAt,
    });
    return { ok: true, value: { token, expiresAt } };
  }

  /** La persona invitada elige nombre y contraseña. La invitación se usa una sola vez. */
  async acceptInvitation(token: string, name: string, password: string): Promise<AuthResult<PublicUser>> {
    const invitation = await this.users.findInvitation(this.secrets.hashToken(token));
    if (!invitation) return { ok: false, reason: 'not_found', detail: 'La invitación no existe' };
    if (invitation.acceptedAt) return { ok: false, reason: 'conflict', detail: 'La invitación ya se usó' };
    if (invitation.expiresAt.getTime() <= this.now()) return { ok: false, reason: 'expired', detail: 'La invitación venció: pedí otra' };
    const cleanName = name.trim();
    if (!cleanName) return { ok: false, reason: 'invalid', detail: 'Falta el nombre' };
    const problem = passwordProblem(password);
    if (problem) return { ok: false, reason: 'invalid', detail: problem };
    if (await this.users.findByEmail(invitation.email)) return { ok: false, reason: 'conflict', detail: 'Ese email ya tiene cuenta' };
    // Compare-and-set antes de crear: dos envíos del formulario no crean dos usuarios.
    if (!(await this.users.markInvitationAccepted(invitation.id))) {
      return { ok: false, reason: 'conflict', detail: 'La invitación ya se usó' };
    }
    const user = await this.users.create({
      organizationId: invitation.organizationId,
      email: invitation.email,
      name: cleanName.slice(0, 80),
      role: invitation.role,
      passwordHash: await this.secrets.hashPassword(password),
    });
    return { ok: true, value: toPublic(user) };
  }

  async listUsers(actor: Actor | null): Promise<AuthResult<PublicUser[]>> {
    if (!can(actor, 'users:manage')) return { ok: false, reason: 'forbidden', detail: 'Solo un Tech Lead ve los usuarios' };
    const org = actor?.kind === 'user' ? actor.organizationId : 'default';
    return { ok: true, value: (await this.users.list(org)).map(toPublic) };
  }

  /** Cambiar un rol. Nunca deja a la organización sin Tech Lead. */
  async changeRole(actor: Actor | null, userId: string, role: UserRole): Promise<AuthResult<PublicUser>> {
    if (!can(actor, 'users:manage')) return { ok: false, reason: 'forbidden', detail: 'Solo un Tech Lead cambia roles' };
    if (!ROLES.includes(role)) return { ok: false, reason: 'invalid', detail: 'Rol inválido' };
    const target = await this.users.findById(userId);
    if (!target || (actor?.kind === 'user' && target.organizationId !== actor.organizationId)) {
      return { ok: false, reason: 'not_found', detail: 'No existe ese usuario' };
    }
    if (target.role === 'TECH_LEAD' && role !== 'TECH_LEAD') {
      const leads = (await this.users.list(target.organizationId)).filter((u) => u.role === 'TECH_LEAD');
      if (leads.length <= 1) return { ok: false, reason: 'conflict', detail: 'Es el único Tech Lead: la organización no puede quedarse sin uno' };
    }
    await this.users.updateRole(userId, role);
    return { ok: true, value: toPublic({ ...target, role }) };
  }
}

function toPublic(u: UserRecord): PublicUser {
  return { id: u.id, email: u.email, name: u.name, role: u.role, organizationId: u.organizationId };
}
