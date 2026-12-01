/**
 * Invita a una persona sin pasar por el dashboard (ADR 0033). Sirve para el
 * PRIMER Tech Lead, cuando todavía no hay nadie que pueda invitar. Imprime el
 * link: la contraseña la elige la persona en el navegador, nunca pasa por acá.
 *
 *   npm run user:invite -- marcos@ejemplo.com TECH_LEAD
 *   (DASHBOARD_URL arma el link; default http://localhost:4000)
 */
import { AuthUseCase } from './application/auth.use-case.js';
import { ROLES, type UserRole } from './domain/auth.js';
import { NodeSecrets } from './infrastructure/auth/node-secrets.js';
import { createPrismaClient, requireDatabaseUrl } from './infrastructure/persistence/prisma-client.factory.js';
import { PrismaUserRepository } from './infrastructure/persistence/prisma-user.repository.js';

const [email, role = 'TECH_LEAD'] = process.argv.slice(2);
if (!email || !(ROLES as readonly string[]).includes(role)) {
  console.error(`Uso: npm run user:invite -- <email> [${ROLES.join('|')}]`);
  process.exit(1);
}
const prisma = createPrismaClient(requireDatabaseUrl());
try {
  const auth = new AuthUseCase(new PrismaUserRepository(prisma), new NodeSecrets());
  const r = await auth.invite({ kind: 'service' }, email, role as UserRole);
  if (!r.ok) {
    console.error(`✗ ${r.detail}`);
    process.exitCode = 1;
  } else {
    const base = (process.env.DASHBOARD_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
    console.log(`✓ Invitación para ${email} (${role}), vence ${r.value.expiresAt.toISOString()}:`);
    console.log(`  ${base}/invite/${r.value.token}`);
  }
} finally {
  await prisma.$disconnect();
}
