import { LIMITS } from '../domain/limits.js';
import { gitBasicAuthHeader } from '../domain/sessionProxy.js';
import { secretsIn } from '../domain/words.js';
import type {
  Clock,
  Hasher,
  Holder,
  SessionReach,
  SessionResolveAnswer,
  SessionResolvePort,
  SessionResolveTarget,
} from './ports.js';

/**
 * Short-lived in-memory cache for `POST /api/relay/session/resolve` (model and git session
 * credentials). Mirrors `resolveCache.ts`:
 *
 * - Caches `(tokenHash, 'model')` and `(tokenHash, 'git')` up to `min(until, now + 60s)` (and
 *   for git, also capped by `expiresAt` so an expired GitHub installation token is never served).
 * - Caches `404 unknown` for `LIMITS.unknownKeptMs` (5 s, bounded to `LIMITS.unknownKept`).
 * - On `410 ended`, drops ALL entries for that token (`model` and `git`), guards against racing
 *   in-flight asks with a monotonic `epoch`, and invokes `onTokenEnded(tokenHash)` so sibling
 *   caches (such as MCP's `resolveCache`) drop the ended token too.
 * - Implements `Holder`: exposes every held relay token, raw API key, raw git token, and
 *   `Basic base64(x-access-token:<gitToken>)` (plus `secretsIn` derivatives) so `@consola/logging`
 *   scrubs every form from every log line.
 */

type Kept = { rawToken: string; answer: SessionReach; freshUntil: number };
type Pending = { rawToken: string; promise: Promise<SessionResolveAnswer> };
type Ended = { rawToken: string; epoch: number; at: number };

export type SessionResolveCache = SessionResolvePort &
  Holder & {
    sweep(): void;
    dropByHash(tokenHash: string): void;
    readonly size: number;
  };

export type SessionResolveCacheOptions = {
  /** Called when a token settles as `410 ended`, letting sibling caches drop it too. */
  onTokenEnded?: (tokenHash: string) => void;
};

const keyOf = (tokenHash: string, target: SessionResolveTarget): string =>
  `${tokenHash}\n${target}`;

const effectiveUntilMs = (answer: SessionReach): number =>
  answer.target === 'git' ? Math.min(answer.untilMs, answer.expiresAtMs) : answer.untilMs;

/** Every secret form of a resolved session credential that must be scrubbed from logs. */
export function sessionReachSecrets(answer: SessionReach): string[] {
  if (answer.target === 'model') {
    return secretsIn([answer.apiKey, `Bearer ${answer.apiKey}`]);
  }
  const basic = gitBasicAuthHeader(answer.token);
  return secretsIn([answer.token, `Bearer ${answer.token}`, basic]);
}

export function createSessionResolveCache(
  port: SessionResolvePort,
  clock: Clock,
  hash: Hasher,
  options: SessionResolveCacheOptions = {},
): SessionResolveCache {
  const kept = new Map<string, Kept>();
  const asking = new Map<string, Pending>();
  const unknownAt = new Map<string, number>();
  let epoch = 0;
  const endedAt = new Map<string, Ended>();

  const spent = (entry: Kept, now: number): boolean =>
    now >= entry.freshUntil && now >= effectiveUntilMs(entry.answer);

  const sweep = (): void => {
    const now = clock.now();
    for (const [key, entry] of kept) if (spent(entry, now)) kept.delete(key);
    for (const [key, at] of unknownAt) if (now - at >= LIMITS.unknownKeptMs) unknownAt.delete(key);
    for (const [tokenHash, end] of endedAt) {
      if (now - end.at >= LIMITS.resolveCacheMs) endedAt.delete(tokenHash);
    }
  };

  const endToken = (tokenHash: string, rawToken: string): void => {
    epoch += 1;
    endedAt.set(tokenHash, { rawToken, epoch, at: clock.now() });
    kept.delete(keyOf(tokenHash, 'model'));
    kept.delete(keyOf(tokenHash, 'git'));
    options.onTokenEnded?.(tokenHash);
  };

  const settle = (
    token: string,
    tokenHash: string,
    key: string,
    askedIn: number,
    answer: SessionResolveAnswer,
  ): SessionResolveAnswer => {
    const now = clock.now();
    const end = endedAt.get(tokenHash);
    if (end !== undefined && end.epoch > askedIn) {
      kept.delete(key);
      return { kind: 'ended' };
    }
    switch (answer.kind) {
      case 'resolved': {
        const until = effectiveUntilMs(answer.answer);
        const freshUntil = Math.min(until, now + LIMITS.resolveCacheMs);
        if (freshUntil > now) kept.set(key, { rawToken: token, answer: answer.answer, freshUntil });
        else kept.delete(key);
        return answer;
      }
      case 'unknown': {
        kept.delete(key);
        unknownAt.delete(key);
        unknownAt.set(key, now);
        for (const oldest of unknownAt.keys()) {
          if (unknownAt.size <= LIMITS.unknownKept) break;
          unknownAt.delete(oldest);
        }
        return answer;
      }
      case 'ended':
        endToken(tokenHash, token);
        return answer;
      case 'unavailable': {
        const old = kept.get(key);
        if (old !== undefined && now < effectiveUntilMs(old.answer)) {
          return { kind: 'resolved', answer: old.answer };
        }
        kept.delete(key);
        return answer;
      }
    }
  };

  return {
    resolveSession(token, target) {
      const tokenHash = hash(token);
      const key = keyOf(tokenHash, target);
      const now = clock.now();
      let entry = kept.get(key);
      if (entry !== undefined && spent(entry, now)) {
        kept.delete(key);
        entry = undefined;
      }
      if (entry !== undefined && now < entry.freshUntil) {
        return Promise.resolve({ kind: 'resolved', answer: entry.answer });
      }
      const pending = asking.get(key);
      if (pending !== undefined) return pending.promise;
      if (entry === undefined) {
        const answeredAt = unknownAt.get(key);
        if (answeredAt !== undefined) {
          if (now - answeredAt < LIMITS.unknownKeptMs) return Promise.resolve({ kind: 'unknown' });
          unknownAt.delete(key);
        }
      }
      const askedIn = epoch;
      // Do not bind a single caller's abort signal to a coalesced API resolve.
      const promise = port
        .resolveSession(token, target)
        .then(
          (answer) => answer,
          (): SessionResolveAnswer => ({ kind: 'unavailable' }),
        )
        .then((answer) => {
          asking.delete(key);
          return settle(token, tokenHash, key, askedIn, answer);
        });
      asking.set(key, { rawToken: token, promise });
      return promise;
    },

    sweep,

    dropByHash(tokenHash: string): void {
      const existing =
        kept.get(keyOf(tokenHash, 'model'))?.rawToken ??
        kept.get(keyOf(tokenHash, 'git'))?.rawToken;
      kept.delete(keyOf(tokenHash, 'model'));
      kept.delete(keyOf(tokenHash, 'git'));
      if (existing !== undefined) {
        epoch += 1;
        endedAt.set(tokenHash, { rawToken: existing, epoch, at: clock.now() });
      }
    },

    held: () => [
      ...[...kept.values()].flatMap((entry) => [
        entry.rawToken,
        ...sessionReachSecrets(entry.answer),
      ]),
      ...[...asking.values()].map((entry) => entry.rawToken),
      ...[...endedAt.values()].map((entry) => entry.rawToken),
    ],

    get size() {
      return kept.size + unknownAt.size;
    },
  };
}
