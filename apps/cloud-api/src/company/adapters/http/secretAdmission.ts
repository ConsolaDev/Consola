import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/**
 * Whether `authorization` carries one of `secrets` (`Bearer <secret>`), for a caller that is no
 * person and presents a secret of the deployment's: the session gateway's and the relay's (one
 * each), and the shared pool's runners' (the current token, then the previous one while it is
 * rotated out). Compared as SHA-256 hashes in constant time, against every secret each time, so
 * neither the presented token's contents nor its length, nor which secret it matched, shows in how
 * long a refusal takes. With no secret configured, nothing is admitted.
 */
export function secretAdmission(
  secrets: string | readonly string[] | null,
): (authorization?: string) => boolean {
  const listed = secrets === null ? [] : typeof secrets === 'string' ? [secrets] : secrets;
  const expected = listed.map(digest);
  return (authorization) => {
    if (expected.length === 0) return false;
    const presented = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    // Compared even when nothing was presented, so a refusal takes as long either way.
    const hash = digest(presented ?? '');
    let matches = false;
    for (const each of expected) matches = timingSafeEqual(hash, each) || matches;
    return matches && presented !== undefined;
  };
}
