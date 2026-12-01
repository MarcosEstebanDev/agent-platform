import { createHash } from 'node:crypto';

/**
 * Qué instancia de la plataforma es dueña de un container (ADR 0029).
 *
 * El janitor decide qué es huérfano mirando SU base. Si dos workers con
 * bases distintas comparten un Docker (local + demo de Railway, ADR 0025),
 * cada uno veía los containers del otro, no encontraba la corrida en su base
 * y los destruía mientras trabajaban. Con este label, cada janitor solo
 * mira los suyos.
 */
export const INSTANCE_LABEL = 'agent-platform.instance';

/**
 * La identidad sale de la base, que es lo que define "quién es dueño": dos
 * workers contra la misma base son la misma instancia y se pueden barrer
 * entre sí, que es lo correcto. Solo host, puerto y nombre de la base, nunca
 * la contraseña: el label lo puede leer cualquiera con acceso a Docker.
 */
export function instanceIdFor(databaseUrl: string | undefined, override?: string): string {
  const explicit = override?.trim();
  if (explicit) return explicit.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 63);
  let identity = 'default';
  if (databaseUrl) {
    try {
      const url = new URL(databaseUrl);
      identity = `${url.hostname}:${url.port}${url.pathname}`;
    } catch {
      identity = 'invalid-url';
    }
  }
  return createHash('sha256').update(identity).digest('hex').slice(0, 12);
}

/** Los argumentos de `docker ps` que listan SOLO los containers de una instancia. */
export function managedFilterArgs(runLabel: string, instance: string): string[] {
  return ['--filter', `label=${runLabel}`, '--filter', `label=${INSTANCE_LABEL}=${instance}`];
}
