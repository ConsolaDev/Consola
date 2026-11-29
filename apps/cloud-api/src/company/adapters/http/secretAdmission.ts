import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/**
 * Whether `authorization` carries `secret` (`Bearer <secret>`), for a caller that is no person and
 * presents a secret of the deployment's (the session gateway's, the relay's). Compared as SHA-256
 * hashes in constant time, so neither its contents nor its length shows in how long a refusal
 * takes. With no secret configured, nothing is admitted.
 */
export function secretAdmission(secret: string | null): (authorization?: string) => boolean {
  const expected = secret === null ? null : digest(secret);
  return (authorization) => {
    if (expected === null) return false;
    const presented = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    // Compared even when nothing was presented, so a refusal takes as long either way.
    const matches = timingSafeEqual(digest(presented ?? ''), expected);
    return matches && presented !== undefined;
  };
}
