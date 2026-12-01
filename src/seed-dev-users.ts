/**
 * Tres usuarios de prueba para desarrollar en local, uno por rol (ADR 0033):
 * lead@acme.test, dev@acme.test y viewer@acme.test, con DEV_SEED_PASSWORD.
 * Se niega a correr contra una base que no sea local: no siembra cuentas con
 * una contraseña conocida en la demo pública.
 */
import { NodeSecrets } from './infrastructure/auth/node-secrets.js';
import { createPrismaClient, requireDatabaseUrl } from './infrastructure/persistence/prisma-client.factory.js';
import { PrismaUserRepository } from './infrastructure/persistence/prisma-user.repository.js';
import { passwordProblem, type UserRole } from './domain/auth.js';

const url = requireDatabaseUrl();
const host = new URL(url).hostname;
if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
  console.error(`✗ La base apunta a ${host}: el seed de usuarios de prueba es solo para una base local.`);
  process.exit(1);
}
const password = process.env.DEV_SEED_PASSWORD ?? '';
const problem = passwordProblem(password);
if (problem) {
  console.error(`✗ DEV_SEED_PASSWORD: ${problem}.`);
  process.exit(1);
}

const prisma = createPrismaClient(url);
try {
  const users = new PrismaUserRepository(prisma);
  const secrets = new NodeSecrets();
  const seed: Array<[string, string, UserRole]> = [
    ['lead@acme.test', 'Lea (Tech Lead)', 'TECH_LEAD'],
    ['dev@acme.test', 'Dante (Dev)', 'DEV'],
    ['viewer@acme.test', 'Vera (Viewer)', 'VIEWER'],
  ];
  for (const [email, name, role] of seed) {
    if (await users.findByEmail(email)) {
      console.log(`  ${email}: ya existe`);
      continue;
    }
    await users.create({ organizationId: 'default', email, name, role, passwordHash: await secrets.hashPassword(password) });
    console.log(`✓ ${email} (${role})`);
  }
} finally {
  await prisma.$disconnect();
}
