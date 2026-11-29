import { LIMITS } from '../domain/limits.js';
import type { Clock, Hasher, ResolveAnswer, ResolvePort, RunReach } from './ports.js';

/**
 * The API's answers for run tokens, kept a short while so a session's every request does not ask
 * the API again (`AGENTS.md`, "The run door"):
 *
 * - **A resolved answer is kept until `min(until, now + LIMITS.resolveCacheMs)`**, the earlier
 *   of the API's word and the relay's own minute, so a clock that runs behind the API's keeps it
 *   no longer.
 * - **A 404 drops it** (`unknown`: a grant removed, a connection gone, for that one server), and
 *   a 410 drops every server the token reached (`ended`: the run is over). The next ask goes to
 *   the API, so an access taken away is never served from what was kept.
 * - **An answer asked before its token ended is not believed.** Each end is numbered (`epoch`),
 *   and an ask that started before its token's latest end settles as `ended` and keeps nothing:
 *   a slow ask for one server cannot bring back a run another server's 410 ended.
 * - **The API's silence grants nothing new.** While the API does not answer (`unavailable`), an
 *   answer past its keeping is served only until its own `until`, never past it, and with
 *   nothing kept the answer is `unavailable`.
 * - **One ask at a time** for one token and server: requests that arrive while the API is being
 *   asked wait for that answer.
 * - **Made-up tokens cost the API little.** A 404 is kept `LIMITS.unknownKeptMs` (by the token's
 *   hash and the server, at most `LIMITS.unknownKept`, the oldest dropped first): it only refuses,
 *   so keeping it widens nothing. And at most `LIMITS.resolvesInFlight` asks are open at once for
 *   keys with nothing kept; past them such a key is `unavailable` at once, without asking. A key
 *   with an answer kept (a live run renewing it) is never held back by that cap.
 *
 * Reports go through untouched.
 */

type Kept = { answer: RunReach; freshUntil: number };

/** How many answers may be kept before those past use are swept. */
const SWEEP_PAST = 256;

/** A token holds no line break (a header carries it), so this joins the two unambiguously. */
const keyOf = (token: string, server: string): string => `${token}\n${server}`;
const tokenOf = (key: string): string => key.slice(0, key.lastIndexOf('\n'));

export function createResolveCache(port: ResolvePort, clock: Clock, hash: Hasher): ResolvePort {
  const kept = new Map<string, Kept>();
  const asking = new Map<string, Promise<ResolveAnswer>>();
  /** The 404s kept, by the token's hash and the server, with when each was answered. */
  const unknownAt = new Map<string, number>();
  /** Asks open for keys with nothing kept. */
  let strangers = 0;
  /** How many token ends there have been: an ask notes it as it starts. */
  let epoch = 0;
  /**
   * Each token's latest end: its epoch, and when, so it is let go once no ask from before it can
   * still be open (the API's adapter gives an ask a few seconds; this keeps it a minute).
   */
  const endedAt = new Map<string, { epoch: number; at: number }>();

  /** Drops every answer no use is left in, and every end no ask can still predate. */
  const sweep = (now: number): void => {
    for (const [key, entry] of kept) {
      if (now >= entry.freshUntil && now >= entry.answer.untilMs) kept.delete(key);
    }
    for (const [token, end] of endedAt) {
      if (now - end.at >= LIMITS.resolveCacheMs) endedAt.delete(token);
    }
  };

  const endToken = (token: string): void => {
    epoch += 1;
    endedAt.set(token, { epoch, at: clock.now() });
    for (const key of [...kept.keys()]) if (tokenOf(key) === token) kept.delete(key);
  };

  const settle = (
    token: string,
    server: string,
    key: string,
    askedIn: number,
    answer: ResolveAnswer,
  ): ResolveAnswer => {
    const now = clock.now();
    const end = endedAt.get(token);
    if (end !== undefined && end.epoch > askedIn) {
      // The token ended while this was asked: whatever the API said then, it is over now.
      kept.delete(key);
      return { kind: 'ended' };
    }
    switch (answer.kind) {
      case 'resolved': {
        const freshUntil = Math.min(answer.answer.untilMs, now + LIMITS.resolveCacheMs);
        if (freshUntil > now) kept.set(key, { answer: answer.answer, freshUntil });
        else kept.delete(key);
        if (kept.size + endedAt.size > SWEEP_PAST) sweep(now);
        return answer;
      }
      case 'unknown': {
        kept.delete(key);
        const unknownKey = keyOf(hash(token), server);
        unknownAt.delete(unknownKey);
        unknownAt.set(unknownKey, now);
        // The oldest first: a map keeps the order its keys were set in.
        for (const oldest of unknownAt.keys()) {
          if (unknownAt.size <= LIMITS.unknownKept) break;
          unknownAt.delete(oldest);
        }
        return answer;
      }
      case 'ended':
        endToken(token);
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
      const now = clock.now();
      const entry = kept.get(key);
      if (entry !== undefined && now < entry.freshUntil) {
        return Promise.resolve({ kind: 'resolved', answer: entry.answer });
      }
      const pending = asking.get(key);
      if (pending !== undefined) return pending;
      if (entry === undefined) {
        const unknownKey = keyOf(hash(token), server);
        const answeredAt = unknownAt.get(unknownKey);
        if (answeredAt !== undefined) {
          if (now - answeredAt < LIMITS.unknownKeptMs) return Promise.resolve({ kind: 'unknown' });
          unknownAt.delete(unknownKey);
        }
      }
      // A key with nothing kept asks only while few such asks are open.
      const stranger = entry === undefined;
      if (stranger && strangers >= LIMITS.resolvesInFlight) {
        return Promise.resolve({ kind: 'unavailable' });
      }
      if (stranger) strangers += 1;
      const askedIn = epoch;
      const asked = port
        .resolve(token, server)
        .then(
          (answer) => answer,
          // The port never throws; one that does is the API not answering.
          (): ResolveAnswer => ({ kind: 'unavailable' }),
        )
        .then((answer) => {
          asking.delete(key);
          if (stranger) strangers -= 1;
          return settle(token, server, key, askedIn, answer);
        });
      asking.set(key, asked);
      return asked;
    },
    report: (calls) => port.report(calls),
  };
}
