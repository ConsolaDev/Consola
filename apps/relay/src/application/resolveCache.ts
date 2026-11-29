import { LIMITS } from '../domain/limits.js';
import type { Clock, ResolveAnswer, ResolvePort, RunReach } from './ports.js';

/**
 * The API's answers for run tokens, kept a short while so a session's every request does not ask
 * the API again (`AGENTS.md`, "The run door"):
 *
 * - **A resolved answer is kept until `min(until, now + LIMITS.resolveCacheMs)`**, the earlier
 *   of the API's word and the relay's own minute, so a clock that runs behind the API's keeps it
 *   no longer.
 * - **A 404 drops it** (`unknown`: a grant removed, a connection gone), and a 410 drops every
 *   server the token reached (`ended`: the run is over). The next ask goes to the API, so an
 *   access taken away is never served from what was kept.
 * - **The API's silence grants nothing new.** While the API does not answer (`unavailable`), an
 *   answer past its keeping is served only until its own `until`, never past it, and with
 *   nothing kept the answer is `unavailable`.
 * - **One ask at a time** for one token and server: requests that arrive while the API is being
 *   asked wait for that answer.
 *
 * Reports go through untouched.
 */

type Kept = { answer: RunReach; freshUntil: number };

/** How many answers may be kept before those past use are swept. */
const SWEEP_PAST = 256;

/** A token holds no line break (a header carries it), so this joins the two unambiguously. */
const keyOf = (token: string, server: string): string => `${token}\n${server}`;
const tokenOf = (key: string): string => key.slice(0, key.lastIndexOf('\n'));

export function createResolveCache(port: ResolvePort, clock: Clock): ResolvePort {
  const kept = new Map<string, Kept>();
  const asking = new Map<string, Promise<ResolveAnswer>>();

  /** Drops every answer no use is left in: past its keeping and past its until. */
  const sweep = (now: number): void => {
    for (const [key, entry] of kept) {
      if (now >= entry.freshUntil && now >= entry.answer.untilMs) kept.delete(key);
    }
  };

  const forgetToken = (token: string): void => {
    for (const key of [...kept.keys()]) if (tokenOf(key) === token) kept.delete(key);
  };

  const settle = (token: string, key: string, answer: ResolveAnswer): ResolveAnswer => {
    const now = clock.now();
    switch (answer.kind) {
      case 'resolved': {
        const freshUntil = Math.min(answer.answer.untilMs, now + LIMITS.resolveCacheMs);
        if (freshUntil > now) kept.set(key, { answer: answer.answer, freshUntil });
        else kept.delete(key);
        if (kept.size > SWEEP_PAST) sweep(now);
        return answer;
      }
      case 'unknown':
        kept.delete(key);
        return answer;
      case 'ended':
        forgetToken(token);
        return answer;
      case 'unavailable': {
        const old = kept.get(key);
        if (old !== undefined && now < old.answer.untilMs) {
          return { kind: 'resolved', answer: old.answer };
        }
        kept.delete(key);
        return answer;
      }
    }
  };

  return {
    resolve(token, server) {
      const key = keyOf(token, server);
      const entry = kept.get(key);
      if (entry !== undefined && clock.now() < entry.freshUntil) {
        return Promise.resolve({ kind: 'resolved', answer: entry.answer });
      }
      const pending = asking.get(key);
      if (pending !== undefined) return pending;
      const asked = port.resolve(token, server).then(
        (answer) => {
          asking.delete(key);
          return settle(token, key, answer);
        },
        () => {
          // The port never throws; one that does is the API not answering.
          asking.delete(key);
          return settle(token, key, { kind: 'unavailable' });
        },
      );
      asking.set(key, asked);
      return asked;
    },
    report: (calls) => port.report(calls),
  };
}
