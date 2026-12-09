import { createRelayApi } from './adapters/api/relayApi.js';
import { openUpstream } from './adapters/mcp/upstream.js';
import { createRunServer, runRoute } from './adapters/mcp/runServer.js';
import { guardedFetch, publicHost } from './adapters/net/guardedFetch.js';
import { oauthHttp } from './adapters/net/oauthHttp.js';
import { runTokenCheck, sha256 } from './adapters/node/hasher.js';
import { withHealth } from './adapters/node/health.js';
import { BODY_MAX, createInternalDoor, internalRoute } from './adapters/node/internalDoor.js';
import { serveRelay } from './adapters/node/server.js';
import {
  clientCredentials,
  discover,
  exchange,
  options,
  refresh,
  register,
  revoke,
} from './application/oauth.js';
import type { OAuthPorts } from './application/oauth.js';
import type { Clock, Holder, Log } from './application/ports.js';
import { probe } from './application/probe.js';
import { createReporter } from './application/reporter.js';
import { createResolveCache } from './application/resolveCache.js';
import { createRunDoor } from './application/runDoor.js';
import type { RelayConfig } from './config.js';
import { LIMITS } from './domain/limits.js';

// What the relay says as it starts, and why it could not: `main.ts` imports only this file,
// `config.ts` and the logger.
export { CannotListen, startedWords } from './domain/doors.js';

/** The machine's clock, its timers never holding the process up. */
export const systemClock: Clock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/**
 * How often idle sessions are ended, the rest have the API asked again, and the cache lets go of
 * what it keeps past use: well within a run's minute (`LIMITS.resolveCacheMs`), so an access
 * taken away ends an idle session within two, and an answer's credential is gone within half a
 * minute of its `until`.
 */
export const SWEEP_EVERY_MS = 30_000;

/**
 * Every secret the relay holds now, which the logger reads for every line and scrubs from it:
 * `RELAY_SECRET`, and each run token and connection credential for as long as it is held, read
 * from where it is kept (`hold`): the resolve cache, the run door's sessions and the internal
 * door's probes, which `startRelay` adds before a door listens.
 */
export type RelaySecrets = {
  (): string[];
  hold(holder: Holder): void;
};

export function relaySecrets(config: RelayConfig): RelaySecrets {
  const holders: Holder[] = [];
  const secrets = (): string[] => [config.secret, ...holders.flatMap((holder) => holder.held())];
  return Object.assign(secrets, { hold: (holder: Holder) => void holders.push(holder) });
}

/** A running relay: where its doors really listen, and how to stop it. */
export type RunningRelay = {
  runHost: string;
  runPort: number;
  internalHost: string;
  internalPort: number;
  /** Sends the API the calls held now, without waiting for the reporter's turn. */
  flush(): Promise<void>;
  /**
   * Stops it, in this order: both doors answer `/healthz` with 503; every session ends, with its
   * server's (a `DELETE` each, within its time), while the doors still listen; both doors stop;
   * the calls held are reported.
   */
  close(): Promise<void>;
};

/**
 * The relay, assembled and listening: the one place adapters are built and handed the ports they
 * need. One guard serves the whole process (its connection pools are never closed), and one
 * opener over it serves both doors: the run door's sessions and the internal door's probes. The
 * guard's time is a call's (`LIMITS.callMs`), the longest a request may take; the opener bounds
 * a connect and a list more tightly. Everything that holds a run token or a credential is added
 * to `secrets`, the logger's, before a door listens. The tests build through it too, on port 0,
 * so they test the wiring that runs.
 */
export async function startRelay(
  config: RelayConfig,
  deps: { log: Log; clock: Clock; secrets: RelaySecrets },
): Promise<RunningRelay> {
  const { log, clock, secrets } = deps;
  const guarded = guardedFetch({
    allowLoopback: config.allowLoopback,
    maxBytes: LIMITS.messageBytes,
    timeoutMs: LIMITS.callMs,
  });
  const open = openUpstream(guarded);
  const api = createRelayApi({ apiUrl: config.apiUrl, secret: config.secret, log });
  const reporter = createReporter(api, clock, log);
  const cache = createResolveCache(api, clock, sha256);
  const door = createRunDoor({
    resolve: cache,
    open,
    hash: sha256,
    report: (call) => reporter.add(call),
    clock,
    log,
  });
  const run = createRunServer({
    door,
    hash: sha256,
    tokenCheck: runTokenCheck(config.secret),
    clock,
    log,
  });
  // A sign-in's requests go through the same guard, each held to a sign-in's own size and time.
  const oauth: OAuthPorts = {
    http: oauthHttp(guarded, {
      maxBytes: LIMITS.oauthBytes,
      timeoutMs: LIMITS.oauthRequestMs,
      onceTimeoutMs: LIMITS.oauthOnceMs,
      askAgainMs: LIMITS.oauthAskAgainMs,
    }),
    hostIsPublic: publicHost({ allowLoopback: config.allowLoopback }),
    rules: { allowLoopback: config.allowLoopback },
  };
  const internal = createInternalDoor({
    secret: config.secret,
    probe: (target, signal) => probe(open, sha256, target, signal),
    oauth: {
      discover: (input, signal) => discover(oauth, input, signal),
      options: (input, signal) => options(oauth, input, signal),
      register: (input, signal) => register(oauth, input, signal),
      exchange: (input, signal) => exchange(oauth, input, signal),
      refresh: (input, signal) => refresh(oauth, input, signal),
      clientCredentials: (input, signal) => clientCredentials(oauth, input, signal),
      revoke: (input, signal) => revoke(oauth, input, signal),
    },
    log,
  });
  secrets.hold(cache);
  secrets.hold(door);
  secrets.hold(internal);
  // Made before the doors listen, since their health checks read it.
  let stopped = false;
  const stopping = (): boolean => stopped;
  // The run door on `HOST`, for sandboxes; the internal door on `INTERNAL_HOST`, loopback unless
  // set, for the API alone.
  const served = await serveRelay({
    run: {
      host: config.host,
      port: config.runPort,
      handle: withHealth(run.handle, stopping),
      maxBytes: LIMITS.messageBytes,
      route: runRoute,
    },
    internal: {
      host: config.internalHost,
      port: config.internalPort,
      handle: withHealth(internal.handle, stopping),
      maxBytes: BODY_MAX,
      route: internalRoute,
    },
    log,
  });

  let stopSweep: (() => void) | undefined;
  const sweepLater = (): void => {
    if (stopped) return;
    stopSweep = clock.after(SWEEP_EVERY_MS, () => {
      cache.sweep();
      run
        .sweep()
        .catch((error: unknown) => log.error('a sweep of the sessions failed', { err: error }))
        .finally(sweepLater);
    });
  };
  sweepLater();

  return {
    runHost: served.runHost,
    runPort: served.runPort,
    internalHost: served.internalHost,
    internalPort: served.internalPort,
    flush: () => reporter.flush(),
    close: async () => {
      stopped = true;
      stopSweep?.();
      await run.close();
      await served.close();
      await reporter.close();
    },
  };
}
