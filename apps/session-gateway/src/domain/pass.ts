import { PASS_TYPE, readPassClaims } from '@consola/runner-protocol';
import type { PassClaims } from '@consola/runner-protocol';

export type { PassClaims } from '@consola/runner-protocol';

/**
 * The session pass, as the gateway checks it before anything reaches a session's host: the same
 * pass the host checks (`packages/host/src/session/core/pass.ts`), by the same rules, read by the
 * protocol's reader (`@consola/runner-protocol`). The API signed it for one person in one
 * session, at most five minutes before it expires, once it had checked that the person sees the
 * session. The signature is an adapter's to check (`adapters/pass`); these are the rules after.
 */

/**
 * Reads a pass whose signature was checked: its JWS header's `typ` is `PASS_TYPE`, and its payload
 * the protocol's claims (`readPassClaims`: `aud`, the fields it names and no other, a lifetime
 * within `PASS_MAX_LIFETIME_SECONDS`). Null for anything that is no pass.
 */
export function readPass(typ: unknown, payload: unknown): PassClaims | null {
  if (typ !== PASS_TYPE) return null;
  const read = readPassClaims(payload);
  return read.ok ? read.value : null;
}

/** A pass issued up to this many seconds ahead of the gateway's clock still counts, as the host's. */
export const CLOCK_SKEW_SECONDS = 60;

/**
 * Why a pass was refused: none sent (`missing`); not one the API signed, or no pass at all
 * (`invalid`); for another session than the address's (`wrong-session`); past its `exp`
 * (`expired`); issued ahead of the clock (`not-yet-valid`); or for a person the API said, since,
 * may no longer reach the session (`revoked`).
 */
export type PassRefusal =
  | 'missing'
  | 'invalid'
  | 'wrong-session'
  | 'expired'
  | 'not-yet-valid'
  | 'revoked';

/**
 * Judges a pass's claims for the session its address names, as the host does: `sid` first, then
 * `exp <= now` is expired, with the clock skew for `iat` only.
 */
export function judgePass(
  claims: PassClaims,
  sessionId: string,
  nowSeconds: number,
): { ok: true } | { ok: false; reason: PassRefusal } {
  if (claims.sid !== sessionId) return { ok: false, reason: 'wrong-session' };
  if (claims.exp <= nowSeconds) return { ok: false, reason: 'expired' };
  if (claims.iat > nowSeconds + CLOCK_SKEW_SECONDS) return { ok: false, reason: 'not-yet-valid' };
  return { ok: true };
}

/** The pass in an `Authorization: Bearer <pass>` header, as the host reads it, or `''`. */
export function bearerOf(authorization: string | null): string {
  const match = /^Bearer\s+(.+)$/i.exec((authorization ?? '').trim());
  return match?.[1]?.trim() ?? '';
}
