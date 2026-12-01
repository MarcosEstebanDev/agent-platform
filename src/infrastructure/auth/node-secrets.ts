import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { SecretsPort } from '../../domain/ports/user-repository.port.js';

const scrypt = (password: string, salt: Buffer, keylen: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(password, salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key))),
  );

/** Parámetros de scrypt. N=2^15: ~100 ms por intento, caro para fuerza bruta. */
const N = 32_768;
const R = 8;
const P = 1;
const KEYLEN = 64;

/**
 * Contraseñas con scrypt (viene en Node: sin dependencias) y tokens de 32
 * bytes aleatorios. El formato guarda los parámetros, así se pueden subir más
 * adelante sin invalidar las contraseñas viejas.
 */
export class NodeSecrets implements SecretsPort {
  async hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: 128 * N * R * 2 });
    return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
  }

  async verifyPassword(password: string, stored: string): Promise<boolean> {
    const [alg, n, r, p, salt, key] = stored.split('$');
    if (alg !== 'scrypt' || !n || !r || !p || !salt || !key) return false;
    const expected = Buffer.from(key, 'base64url');
    const N2 = Number(n);
    const R2 = Number(r);
    const actual = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, {
      N: N2,
      r: R2,
      p: Number(p),
      maxmem: 128 * N2 * R2 * 2,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  newToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
