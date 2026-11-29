import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Hasher, TokenCheck } from '../../application/ports.js';
import { RUN_TOKEN_PATTERN } from '../../domain/calls.js';

/**
 * The relay's hash, its comparison of a secret and its check of a run token's tag, over
 * `node:crypto` (`createHash`, `createHmac` and `timingSafeEqual` alone: `boundary.test.ts`).
 * The relay makes no key and no token, and signs nothing.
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

/** What the tag's key is derived for, as the API derives it. */
const TAG_PURPOSE = 'consola relay run token v1';
const RANDOM_BYTES = 32;
const TAG_BYTES = 16;

/**
 * Whether a token is one the API made with `secret`: 64 letters of base64url, 48 bytes, the last
 * 16 the first 16 of HMAC-SHA256 of the first 32 under `HMAC-SHA256(secret, TAG_PURPOSE)`,
 * compared in constant time. 64 letters of base64url carry 48 bytes exactly, so a token has one
 * spelling.
 */
export function runTokenCheck(secret: string): TokenCheck {
  const key = createHmac('sha256', secret).update(TAG_PURPOSE).digest();
  return (token) => {
    if (!RUN_TOKEN_PATTERN.test(token)) return false;
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.byteLength !== RANDOM_BYTES + TAG_BYTES) return false;
    const expected = createHmac('sha256', key)
      .update(bytes.subarray(0, RANDOM_BYTES))
      .digest()
      .subarray(0, TAG_BYTES);
    return timingSafeEqual(bytes.subarray(RANDOM_BYTES), expected);
  };
}
