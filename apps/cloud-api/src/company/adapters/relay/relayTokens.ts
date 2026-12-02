import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { RelayTokens } from '../../application/connectionPorts.js';

const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** What the tag's key is derived for: the relay derives it the same way (`apps/relay`). */
const TAG_PURPOSE = 'consola relay run token v1';
const RANDOM_BYTES = 32;
const TAG_BYTES = 16;

/**
 * A run's token for `random`: `base64url(random || tag)`, 48 bytes in 64 letters, where `tag`
 * is the first 16 bytes of HMAC-SHA256 of `random` under `HMAC-SHA256(secret, TAG_PURPOSE)`. The
 * relay holds `RELAY_SECRET` too, so it refuses a made-up token by its tag alone, before it reads
 * anything or asks this app. Exported for the test vector the relay's test shares.
 */
export function relayTokenOf(secret: string, random: Uint8Array): string {
  const key = createHmac('sha256', secret).update(TAG_PURPOSE).digest();
  const tag = createHmac('sha256', key).update(random).digest().subarray(0, TAG_BYTES);
  return Buffer.concat([random, tag]).toString('base64url');
}

/**
 * The relay tokens of runs' agents: 32 random bytes and their tag (`relayTokenOf`), in base64url, and the
 * SHA-256 in hex of the whole token, which is all the app keeps. A token is a bearer for the
 * relay's run door: it never reaches a log or a record. With no relay configured (no
 * `RELAY_SECRET`), none is made.
 */
export function createRelayTokens(secret: string | null): RelayTokens {
  return {
    mint() {
      if (secret === null) {
        throw new Error('A run token needs RELAY_SECRET: no relay is configured.');
      }
      const token = relayTokenOf(secret, randomBytes(RANDOM_BYTES));
      return { token, hash: hashOf(token) };
    },
    hashOf,
  };
}
