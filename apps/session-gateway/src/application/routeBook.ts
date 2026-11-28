import {
  LOOKUP_BURST,
  LOOKUPS_PER_SECOND,
  ROUTE_FRESH_MS,
  ROUTES_MAX,
  UNKNOWN_FOR_MS,
} from '../domain/limits.js';
import type { Clock, HostRoute, Log, SessionApi } from './ports.js';
import { tokenBucket } from './tokenBucket.js';

/**
 * Where a request for a session goes: its host's route; `unknown`, no running session has the id;
 * `unavailable`, the API does not answer and the gateway holds no route for it; or `limited`, too
 * many lookups of sessions the gateway does not know.
 */
export type Lookup =
  | { readonly kind: 'route'; readonly route: HostRoute }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'limited' };

type Entry =
  | { readonly kind: 'route'; readonly route: HostRoute; readonly at: number }
  | { readonly kind: 'unknown'; readonly at: number };

export type RouteBookLimits = {
  freshMs: number;
  unknownForMs: number;
  max: number;
  lookupsPerSecond: number;
  lookupBurst: number;
};

const LIMITS: RouteBookLimits = {
  freshMs: ROUTE_FRESH_MS,
  unknownForMs: UNKNOWN_FOR_MS,
  max: ROUTES_MAX,
  lookupsPerSecond: LOOKUPS_PER_SECOND,
  lookupBurst: LOOKUP_BURST,
};

/**
 * The routes the gateway holds, asked of the API once per session and kept while the session
 * runs, so an open chat, and a new request of a running session, never wait on the API:
 *
 * - **A route** is used for `freshMs`, then asked again by the next request; while the API does not
 *   answer, the route held is used still. Only the API saying the session is not running ends it
 *   (`unknown`), or the sockets' check refusing one of its pairs (`forget`).
 * - **An unknown id** is kept as unknown for `unknownForMs`, so naming an address nobody has asks
 *   the API once, not once per request.
 * - **Lookups are limited** across every session (`lookupsPerSecond`, `lookupBurst`); past the limit
 *   a session with a route held keeps it, and one without is `limited`. One lookup per session is
 *   asked at a time, and every request waiting on it gets its answer.
 * - At most `max` entries are held, the oldest dropped first.
 */
export function routeBook(
  ports: { api: SessionApi; clock: Clock; log: Log },
  limits: Partial<RouteBookLimits> = {},
) {
  const { freshMs, unknownForMs, max, lookupsPerSecond, lookupBurst } = { ...LIMITS, ...limits };
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<Lookup>>();
  const lookups = tokenBucket(ports.clock, lookupsPerSecond, lookupBurst);

  const remember = (sessionId: string, entry: Entry): void => {
    entries.delete(sessionId);
    entries.set(sessionId, entry);
    while (entries.size > max) {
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
        ports.log(`session ${sessionId}: the API did not answer; its route held is kept`);
        return { kind: 'route', route: held };
    }
  }

  return {
    lookup(sessionId: string): Promise<Lookup> {
      const entry = entries.get(sessionId);
      const age = entry === undefined ? Number.POSITIVE_INFINITY : ports.clock.nowMs() - entry.at;
      if (entry?.kind === 'route' && age < freshMs) {
        return Promise.resolve({ kind: 'route', route: entry.route });
      }
      if (entry?.kind === 'unknown' && age < unknownForMs) {
        return Promise.resolve({ kind: 'unknown' });
      }
      const held = entry?.kind === 'route' ? entry.route : null;
      const asking = pending.get(sessionId);
      if (asking !== undefined) return asking;
      if (!lookups.take()) {
        return Promise.resolve(
          held === null ? { kind: 'limited' } : { kind: 'route', route: held },
        );
      }
      const promise = ask(sessionId, held).finally(() => pending.delete(sessionId));
      pending.set(sessionId, promise);
      return promise;
    },

    /** Drops what is held for a session: the next request asks the API again. */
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
  };
}

export type RouteBook = ReturnType<typeof routeBook>;
