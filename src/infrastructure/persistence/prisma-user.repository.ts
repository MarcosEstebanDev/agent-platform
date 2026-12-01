import type { UserRole } from '../../domain/auth.js';
import type {
  InvitationRecord,
  UserRecord,
  UserRepositoryPort,
} from '../../domain/ports/user-repository.port.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

/** Usuarios, sesiones e invitaciones en Postgres (ADR 0033). */
export class PrismaUserRepository implements UserRepositoryPort {
  constructor(private readonly prisma: PrismaClient) {}

  async findByEmail(email: string): Promise<UserRecord | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async findById(id: string): Promise<UserRecord | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  async create(input: {
    organizationId: string;
    email: string;
    name: string;
    role: UserRole;
    passwordHash: string;
  }): Promise<UserRecord> {
    return this.prisma.user.create({ data: input });
  }

  async list(organizationId: string): Promise<UserRecord[]> {
    return this.prisma.user.findMany({ where: { organizationId }, orderBy: { createdAt: 'asc' } });
  }

  async updateRole(id: string, role: UserRole): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { role } });
  }

  async recordFailedLogin(id: string, lockUntil: Date | null): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { failedLogins: { increment: 1 }, ...(lockUntil ? { lockedUntil: lockUntil } : {}) },
    });
  }

  async resetFailedLogins(id: string): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { failedLogins: 0, lockedUntil: null } });
  }

  async createSession(input: { userId: string; tokenHash: string; expiresAt: Date }): Promise<void> {
    await this.prisma.session.create({ data: input });
  }

  async findSession(tokenHash: string): Promise<{ expiresAt: Date; user: UserRecord } | null> {
    const s = await this.prisma.session.findUnique({ where: { tokenHash }, include: { user: true } });
    return s ? { expiresAt: s.expiresAt, user: s.user } : null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { tokenHash } });
  }

  async createInvitation(input: {
    organizationId: string;
    email: string;
    role: UserRole;
    tokenHash: string;
    invitedById: string | null;
    expiresAt: Date;
  }): Promise<InvitationRecord> {
    return this.prisma.invitation.create({ data: input });
  }

  async findInvitation(tokenHash: string): Promise<InvitationRecord | null> {
    return this.prisma.invitation.findUnique({ where: { tokenHash } });
  }

  async markInvitationAccepted(id: string): Promise<boolean> {
    const { count } = await this.prisma.invitation.updateMany({
      where: { id, acceptedAt: null },
      data: { acceptedAt: new Date() },
    });
    return count === 1;
  }
}
