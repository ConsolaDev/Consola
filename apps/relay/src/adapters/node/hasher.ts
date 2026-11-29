import { createHash, timingSafeEqual } from 'node:crypto';
import type { Hasher } from '../../application/ports.js';

/**
 * The relay's hash, and its one comparison of a secret, over `node:crypto` (`createHash` and
 * `timingSafeEqual` alone: `boundary.test.ts`). The relay makes no key and signs nothing.
 */

/** SHA-256 of a text's UTF-8, as 64 lowercase hex digits: the tools' hash and a token's. */
export const sha256: Hasher = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const digestOf = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();

/**
 * Whether a header carries `Bearer <secret>`, compared as two SHA-256 digests in constant time:
 * two values of 32 bytes each, whatever was sent, so neither the time nor a length tells a
 * caller how near it came.
 */
export function bearerCheck(secret: string): (authorization: string | null) => boolean {
  const expected = digestOf(`Bearer ${secret}`);
  return (authorization) => timingSafeEqual(digestOf(authorization ?? ''), expected);
}
