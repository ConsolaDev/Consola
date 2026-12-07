import {
  ADDRESS_LOOKUP_BURST,
  ADDRESS_LOOKUPS_PER_SECOND,
  PASS_LOOKUP_BURST,
  PASS_LOOKUPS_PER_SECOND,
  ROUTE_FRESH_MS,
  ROUTES_MAX,
  UNKNOWN_FOR_MS,
} from '../domain/limits.js';
import type { Clock, HostRoute, Log, SessionApi } from './ports.js';
import { tokenBucket } from './tokenBucket.js';

/**
 * Where a request for a session goes: its host's route; `unknown`, no running session has the id
 * (or none is held, for a request that may not ask); `unavailable`, the API does not answer and the
 * gateway holds no route for it; or `limited`, too many lookups of the kind it may make.
 */
export type Lookup =
  | { readonly kind: 'route'; readonly route: HostRoute }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'limited' };

/**
 * What lets a request ask the API for a route the gateway does not hold:
 *
 * - `pass`: a pass the gateway verified for the session (signature, claims, `sid`), the strongest
 *   proof, with a budget of its own that nothing else spends;
 * - `address`: only its address's tag (a request with no pass: t3's client reads the descriptor
 *   first, with no token), with a budget of its own, so pass-less requests never take a verified
 *   one's lookup;
 * - `held`: nothing (a socket's upgrade, whose ticket a verified request made, so its route is held):
 *   it is served from a route held, and is otherwise unknown, with the API never asked.
 */
export type LookupRight = 'pass' | 'address' | 'held';

type Entry =
  | { readonly kind: 'route'; readonly route: HostRoute; readonly at: number }
  | { readonly kind: 'unknown'; readonly at: number };

export type RouteBookLimits = {
  freshMs: number;
  unknownForMs: number;
  max: number;
  passLookupsPerSecond: number;
  passLookupBurst: number;
  addressLookupsPerSecond: number;
  addressLookupBurst: number;
};

const LIMITS: RouteBookLimits = {
  freshMs: ROUTE_FRESH_MS,
  unknownForMs: UNKNOWN_FOR_MS,
  max: ROUTES_MAX,
  passLookupsPerSecond: PASS_LOOKUPS_PER_SECOND,
  passLookupBurst: PASS_LOOKUP_BURST,
  addressLookupsPerSecond: ADDRESS_LOOKUPS_PER_SECOND,
  addressLookupBurst: ADDRESS_LOOKUP_BURST,
};

/**
 * The routes the gateway holds, asked of the API once per session and kept while the session
 * runs, so an open chat, and a new request of a running session, never wait on the API:
 *
 * - **A route** is used for `freshMs`, then asked again by the next request that may ask; while the
 *   API does not answer, the route held is used still. Only the API saying the session is not
 *   running ends it (`unknown`), or the sockets' check refusing one of its pairs (`forget`).
 * - **An unknown id** is kept as unknown for `unknownForMs`, so asking again costs nothing.
 * - **Who may ask** (`LookupRight`): a request with a verified pass, on a budget of its own; one
 *   with only a verified address, on another; a socket's upgrade never. Past its budget, a session
 *   with a route held keeps it, and one without is `limited`. One lookup per session is asked at a
 *   time, and every request waiting on it gets its answer.
 * - At most `max` entries are held, the oldest dropped first.
 */
export function routeBook(
  ports: { api: SessionApi; clock: Clock; log: Log },
  limits: Partial<RouteBookLimits> = {},
) {
  const settings = { ...LIMITS, ...limits };
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<Lookup>>();
  const budgets = {
    pass: tokenBucket(ports.clock, settings.passLookupsPerSecond, settings.passLookupBurst),
    address: tokenBucket(
      ports.clock,
      settings.addressLookupsPerSecond,
      settings.addressLookupBurst,
    ),
  };

  const remember = (sessionId: string, entry: Entry): void => {
    entries.delete(sessionId);
    entries.set(sessionId, entry);
    while (entries.size > settings.max) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  };

  async function ask(sessionId: string, held: HostRoute | null): Promise<Lookup> {
    const answer = await ports.api.route(sessionId);
    const at = ports.clock.nowMs();
    switch (answer.kind) {
      case 'route':
        remember(sessionId, { kind: 'route', route: answer.route, at });
        return answer;
      case 'unknown':
        remember(sessionId, { kind: 'unknown', at });
        return answer;
      case 'unavailable':
        if (held === null) return answer;
        ports.log.warn(`session ${sessionId}: the API did not answer; its route held is kept`, {
          sessionId,
        });
        return { kind: 'route', route: held };
    }
  }

  return {
    lookup(sessionId: string, right: LookupRight): Promise<Lookup> {
      const entry = entries.get(sessionId);
      const age = entry === undefined ? Number.POSITIVE_INFINITY : ports.clock.nowMs() - entry.at;
      const held = entry?.kind === 'route' ? entry.route : null;
      if (held !== null && (age < settings.freshMs || right === 'held')) {
        return Promise.resolve({ kind: 'route', route: held });
      }
      if (entry?.kind === 'unknown' && age < settings.unknownForMs) {
        return Promise.resolve({ kind: 'unknown' });
      }
      if (right === 'held') return Promise.resolve({ kind: 'unknown' });
      const asking = pending.get(sessionId);
      if (asking !== undefined) return asking;
      if (!budgets[right].take()) {
        return Promise.resolve(
          held === null ? { kind: 'limited' } : { kind: 'route', route: held },
        );
      }
      const promise = ask(sessionId, held).finally(() => pending.delete(sessionId));
      pending.set(sessionId, promise);
      return promise;
    },

    /** Drops what is held for a session: the next request that may ask asks the API again. */
    forget(sessionId: string): void {
      entries.delete(sessionId);
    },

    /**
     * Marks a session's route as one to ask again (its host answered as no host does), keeping it
     * for use while the API does not answer.
     */
    doubt(sessionId: string): void {
      const entry = entries.get(sessionId);
      if (entry?.kind === 'route') {
        entries.set(sessionId, { ...entry, at: Number.NEGATIVE_INFINITY });
      }
    },

    /** How many routes and unknown ids are held. */
    size(): number {
      return entries.size;
    },

    /** Every sandbox header value of the routes held: credentials, while they are held. */
    credentials(): string[] {
      return [...entries.values()].flatMap((entry) =>
        entry.kind === 'route' ? Object.values(entry.route.headers) : [],
      );
    },
  };
}

export type RouteBook = ReturnType<typeof routeBook>;
