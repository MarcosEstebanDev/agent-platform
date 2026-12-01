import type { UserRole } from '../auth.js';

/** Usuarios, sesiones e invitaciones (ADR 0033). */

export interface UserRecord {
  id: string;
  organizationId: string;
  email: string;
  name: string;
  role: UserRole;
  passwordHash: string;
  failedLogins: number;
  lockedUntil: Date | null;
  createdAt: Date;
}

export interface InvitationRecord {
  id: string;
  organizationId: string;
  email: string;
  role: UserRole;
  expiresAt: Date;
  acceptedAt: Date | null;
}

export interface UserRepositoryPort {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  create(input: { organizationId: string; email: string; name: string; role: UserRole; passwordHash: string }): Promise<UserRecord>;
  list(organizationId: string): Promise<UserRecord[]>;
  updateRole(id: string, role: UserRole): Promise<void>;
  /** Suma un fallo; si llega al tope, traba la cuenta hasta `lockUntil`. */
  recordFailedLogin(id: string, lockUntil: Date | null): Promise<void>;
  resetFailedLogins(id: string): Promise<void>;

  createSession(input: { userId: string; tokenHash: string; expiresAt: Date }): Promise<void>;
  /** La sesión y su usuario, si existe. Que no esté vencida lo decide el caso de uso. */
  findSession(tokenHash: string): Promise<{ expiresAt: Date; user: UserRecord } | null>;
  deleteSession(tokenHash: string): Promise<void>;

  createInvitation(input: {
    organizationId: string;
    email: string;
    role: UserRole;
    tokenHash: string;
    invitedById: string | null;
    expiresAt: Date;
  }): Promise<InvitationRecord>;
  findInvitation(tokenHash: string): Promise<InvitationRecord | null>;
  /** Compare-and-set: false si ya estaba aceptada (dos clicks no crean dos usuarios). */
  markInvitationAccepted(id: string): Promise<boolean>;
}

/** Contraseñas y tokens. Puerto para que el caso de uso no dependa de node:crypto. */
export interface SecretsPort {
  hashPassword(password: string): Promise<string>;
  verifyPassword(password: string, hash: string): Promise<boolean>;
  /** Un token aleatorio para cookies y links. Se muestra una vez; se guarda hasheado. */
  newToken(): string;
  hashToken(token: string): string;
}
