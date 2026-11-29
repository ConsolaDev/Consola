import { createHmac } from 'node:crypto';

/**
 * A run's token as the API mints one (`relayTokenOf` in `apps/cloud-api`): `base64url(random ||
 * tag)`, the tag the first 16 bytes of HMAC-SHA256 of the 32 random bytes under
 * `HMAC-SHA256(secret, "consola relay run token v1")`. Here the random bytes come from `seed`, so a
 * test names its tokens.
 */
export function mintRunToken(secret: string, seed: string): string {
  const random = Buffer.from(seed.padEnd(32, '.').slice(0, 32), 'utf8');
  const key = createHmac('sha256', secret).update('consola relay run token v1').digest();
  const tag = createHmac('sha256', key).update(random).digest().subarray(0, 16);
  return Buffer.concat([random, tag]).toString('base64url');
}

/** A token of a run's shape whose tag no secret made: what an attacker without one sends. */
export function forgedRunToken(seed: string): string {
  const random = Buffer.from(seed.padEnd(32, '.').slice(0, 32), 'utf8');
  return Buffer.concat([random, Buffer.alloc(16, 7)]).toString('base64url');
}
