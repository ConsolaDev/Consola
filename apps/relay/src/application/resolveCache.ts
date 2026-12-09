import { runKey } from '../domain/calls.js';
import { LIMITS } from '../domain/limits.js';
import { secretsIn } from '../domain/words.js';
import type { Clock, Hasher, Holder, ResolveAnswer, ResolvePort, RunReach } from './ports.js';

/**
 * The API's answers for run tokens, kept a short while so a session's every request does not ask
 * the API again (`AGENTS.md`, "The run door"):
 *
 * - **A resolved answer is kept until `min(until, now + LIMITS.resolveCacheMs)`**, the earlier
 *   of the API's word and the relay's own minute, so a clock that runs behind the API's keeps it
 *   no longer.
 * - **A 404 drops it** (`unknown`: a grant removed, a connection gone, for that one server), and
 *   a 410 drops every server of the whole run (`ended`: the run is over), for each of its agents'
 *   tokens. The next ask goes to the API, so an access taken away is never served from what was
 *   kept.
 * - **An answer asked before its run ended is not believed.** Each end is numbered (`epoch`), and
 *   an ask that started before its run's latest end settles as `ended` and keeps nothing: a slow
 *   ask for one server, or with another agent's token, cannot bring back a run a 410 ended.
 * - **The API's silence grants nothing new.** While the API does not answer (`unavailable`), an
 *   answer past its keeping is served only until its own `until`, never past it, and with
 *   nothing kept the answer is `unavailable`.
 * - **One ask at a time** for one token and server: requests that arrive while the API is being
 *   asked wait for that answer.
 * - **A token nobody has costs the API one ask.** A 404 is kept `LIMITS.unknownKeptMs` (by the
 *   token's hash and the server, at most `LIMITS.unknownKept`, the oldest dropped first): it only
 *   refuses, so keeping it widens nothing. There is no cap on asks across runs: a made-up token
 *   never reaches the cache (the run door checks its tag first), and one token's asks are bounded
 *   (`LIMITS.opensUnresolvedPerToken`, then its run's `LIMITS.sessionsPerRun`), so no run's asks
 *   can hold back another's.
 *
 * - **A refused credential always asks.** What is kept holds the credential a server just answered
 *   401 to, so it is not served: the API is asked, told which was refused, and its answer kept.
 *
 * Reports go through untouched.
 */

type Kept = { answer: RunReach; freshUntil: number };

/**
 * The cache: the API's port, how what it keeps is let go, and what it holds (`held`): the token
 * and credential of every answer kept, and the token of every ask under way or ended a short
 * while ago.
 */
export type ResolveCache = ResolvePort &
  Holder & {
    /**
     * Lets go of every answer no use is left in (past its keeping and its `until`, with its
     * credential), every 404 past its keeping and every end no ask can still predate. The relay's
     * sweep calls it (`SWEEP_EVERY_MS`).
     */
    sweep(): void;
    /** How many answers and 404s it keeps. */
    readonly size: number;
  };

/** A token holds no line break (a header carries it), so this joins the two unambiguously. */
const keyOf = (token: string, server: string): string => `${token}\n${server}`;
const tokenOf = (key: string): string => key.slice(0, key.lastIndexOf('\n'));

export function createResolveCache(port: ResolvePort, clock: Clock, hash: Hasher): ResolveCache {
  const kept = new Map<string, Kept>();
  const asking = new Map<string, Promise<ResolveAnswer>>();
  /** The 404s kept, by the token's hash and the server, with when each was answered. */
  const unknownAt = new Map<string, number>();
  /** How many token ends there have been: an ask notes it as it starts. */
  let epoch = 0;
  /**
   * The latest end of each token and of each run (`runKey`, which no token can spell): its epoch,
   * and when, so it is let go once no ask from before it can still be open (the API's adapter gives
   * an ask a few seconds; this keeps it a minute).
   */
  const endedAt = new Map<string, { epoch: number; at: number }>();
  /**
   * The run each token belongs to, as its last answer said, and when. Kept while any answer of the
   * token is, and two minutes past its last use: a token in use is asked for every minute, so past
   * that it has no session left for its run's end to reach.
   */
  const runs = new Map<string, { run: string; at: number }>();

  /** Whether a kept answer has no use left: past its keeping, and past its own `until`. */
  const spent = (entry: Kept, now: number): boolean =>
    now >= entry.freshUntil && now >= entry.answer.untilMs;

  const sweep = (): void => {
    const now = clock.now();
    for (const [key, entry] of kept) if (spent(entry, now)) kept.delete(key);
    for (const [key, at] of unknownAt) if (now - at >= LIMITS.unknownKeptMs) unknownAt.delete(key);
    for (const [token, end] of endedAt) {
      if (now - end.at >= LIMITS.resolveCacheMs) endedAt.delete(token);
    }
    const inUse = new Set([...kept.keys()].map(tokenOf));
    for (const [token, held] of runs) {
      if (now - held.at >= 2 * LIMITS.resolveCacheMs && !inUse.has(token)) runs.delete(token);
    }
  };

  /** The run `token` belongs to: what it still keeps of it says, or what its last answer said. */
  const runOf = (token: string): string | undefined => {
    for (const [key, entry] of kept) if (tokenOf(key) === token) return runKey(entry.answer);
    return runs.get(token)?.run;
  };

  /**
   * The API said `token`'s run is over: nothing kept for any of that run's tokens is served. The run
   * is the one the API names, or, from an API that names none, the one the relay knows the token by.
   */
  const endRunOf = (
    token: string,
    named: { workspaceId: string; sessionId: string } | null,
  ): void => {
    epoch += 1;
    const end = { epoch, at: clock.now() };
    const run = named === null ? runOf(token) : runKey(named);
    endedAt.set(token, end);
    if (run !== undefined) endedAt.set(run, end);
    for (const [key, entry] of [...kept]) {
      if (tokenOf(key) === token || runKey(entry.answer) === run) kept.delete(key);
    }
  };

  /** Whether `token`, or the run its answer names, ended after the ask that began in `askedIn`. */
  const endedSince = (token: string, answer: ResolveAnswer, askedIn: number): boolean => {
    const run = answer.kind === 'resolved' ? runKey(answer.answer) : runOf(token);
    const ends = [endedAt.get(token), run === undefined ? undefined : endedAt.get(run)];
    return ends.some((end) => end !== undefined && end.epoch > askedIn);
  };

  const settle = (
    token: string,
    server: string,
    key: string,
    askedIn: number,
    answer: ResolveAnswer,
  ): ResolveAnswer => {
    const now = clock.now();
    if (endedSince(token, answer, askedIn)) {
      // The run ended while this was asked: whatever the API said then, it is over now.
      kept.delete(key);
      return { kind: 'ended', run: null };
    }
    switch (answer.kind) {
      case 'resolved': {
        runs.set(token, { run: runKey(answer.answer), at: now });
        const freshUntil = Math.min(answer.answer.untilMs, now + LIMITS.resolveCacheMs);
        if (freshUntil > now) kept.set(key, { answer: answer.answer, freshUntil });
        else kept.delete(key);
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
        endRunOf(token, answer.run);
        return answer;
      case 'unavailable': {
        const old = kept.get(key);
        if (old !== undefined && now < old.answer.untilMs) {
          // Still in use, so still known by its run.
          runs.set(token, { run: runKey(old.answer), at: now });
          return { kind: 'resolved', answer: old.answer };
        }
        kept.delete(key);
        return answer;
      }
    }
  };

  const ask = (
    token: string,
    server: string,
    key: string,
    refused?: string,
  ): Promise<ResolveAnswer> => {
    const askedIn = epoch;
    return port
      .resolve(token, server, refused)
      .then(
        (answer) => answer,
        // The port never throws; one that does is the API not answering.
        (): ResolveAnswer => ({ kind: 'unavailable' }),
      )
      .then((answer) => settle(token, server, key, askedIn, answer));
  };

  return {
    resolve(token, server, refused) {
      const key = keyOf(token, server);
      if (refused !== undefined) return ask(token, server, key, refused);
      const now = clock.now();
      let entry = kept.get(key);
      // An answer with no use left is let go as it is read, its credential with it.
      if (entry !== undefined && spent(entry, now)) {
        kept.delete(key);
        entry = undefined;
      }
      if (entry !== undefined && now < entry.freshUntil) {
        return Promise.resolve({ kind: 'resolved', answer: entry.answer });
      }
      const pending = asking.get(key);
      if (pending !== undefined) return pending;
      const hashedKey = keyOf(hash(token), server);
      if (entry === undefined) {
        const answeredAt = unknownAt.get(hashedKey);
        if (answeredAt !== undefined) {
          if (now - answeredAt < LIMITS.unknownKeptMs) return Promise.resolve({ kind: 'unknown' });
          unknownAt.delete(hashedKey);
        }
      }
      const asked = ask(token, server, key).then((answer) => {
        asking.delete(key);
        return answer;
      });
      asking.set(key, asked);
      return asked;
    },
    report: (calls) => port.report(calls),
    sweep,
    held: () => [
      ...[...kept].flatMap(([key, entry]) => [
        tokenOf(key),
        ...secretsIn(Object.values(entry.answer.headers)),
      ]),
      ...[...asking.keys()].map(tokenOf),
      ...endedAt.keys(),
    ],
    get size() {
      return kept.size + unknownAt.size;
    },
  };
}
