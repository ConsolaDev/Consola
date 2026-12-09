import { createAddressTags } from './adapters/address/addressTags.js';
import {
  createAppDocuments,
  createSandboxLinks,
  createSessionApi,
} from './adapters/api/sessionApi.js';
import { createLinkCookies } from './adapters/cookie/linkCookies.js';
import { serveGateway } from './adapters/node/server.js';
import {
  createGrantVerifier,
  createLinkGrantVerifier,
  createPassVerifier,
} from './adapters/pass/passVerifier.js';
import { fetchUpstream } from './adapters/upstream/upstream.js';
import { createGateway } from './application/gateway.js';
import type { Gateway, GatewaySettings } from './application/gateway.js';
import type { Clock, Log, Timers } from './application/ports.js';
import type { GatewayConfig } from './config.js';
import { SOCKET_CHECK_EVERY_MS } from './domain/limits.js';

/** The machine's clock. */
export const systemClock: Clock = { nowMs: () => Date.now() };

/** The runtime's timers, none of which keeps the process alive. */
export const systemTimers: Timers = {
  after(ms, run) {
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

/**
 * Every secret the gateway holds now, for its logger to scrub from each line: `GATEWAY_SECRET`
 * (which the address tags' and links' cookies' keys are derived from, as bytes that are never
 * text), and once it runs, every sandbox credential it holds (`heldCredentials`). The pass key is
 * the API's public half, and no secret.
 */
export function gatewaySecrets(
  config: GatewayConfig,
  gateway?: Pick<Gateway, 'heldCredentials'>,
): string[] {
  return [config.secret, ...(gateway?.heldCredentials() ?? [])];
}

/** A running gateway: the port it listens on, and how to stop it. */
export type RunningGateway = {
  port: number;
  gateway: Gateway;
  close(): Promise<void>;
};

/**
 * The gateway, assembled and listening: the one place adapters are built and handed the ports
 * they need. The API's pass key is imported here (a key that is no Ed25519 public key fails
 * here), and the sockets' check runs on a timer, every `checkEveryMs`, until the gateway stops.
 * `log` is the ring's one logger, which scrubs `gatewaySecrets`. The tests build through it too,
 * on port 0, so they test the wiring that runs.
 */
export async function startGateway(
  config: GatewayConfig,
  options: {
    log: Log;
    clock?: Clock;
    timers?: Timers;
    checkEveryMs?: number;
    settings?: Omit<GatewaySettings, 'hostSuffix'>;
  },
): Promise<RunningGateway> {
  const { log } = options;
  const clock = options.clock ?? systemClock;
  const gateway = createGateway(
    {
      api: createSessionApi({ apiUrl: config.apiUrl, secret: config.secret }),
      passes: await createPassVerifier(config.passPublicKey),
      addresses: await createAddressTags(config.secret),
      upstream: fetchUpstream(),
      documents: createAppDocuments({ apiUrl: config.apiUrl, secret: config.secret }),
      grants: await createGrantVerifier(config.passPublicKey),
      links: createSandboxLinks({ apiUrl: config.apiUrl, secret: config.secret }),
      linkGrants: await createLinkGrantVerifier(config.passPublicKey),
      cookies: await createLinkCookies(config.secret),
      clock,
      timers: options.timers ?? systemTimers,
      log,
    },
    {
      hostSuffix: config.hostSuffix,
      ...options.settings,
      // Saved app documents, each session's on an origin of its own, framed by the web app alone.
      appDocuments:
        config.appDocuments === null
          ? undefined
          : {
              hostSuffix: config.appDocuments.hostSuffix,
              webOrigin: config.appDocuments.webOrigin,
              ...options.settings?.appDocuments,
            },
      // Sandbox links, each on an origin of its own, opened behind the gateway's own cookie.
      links:
        config.links === null
          ? undefined
          : {
              hostSuffix: config.links.hostSuffix,
              webOrigin: config.links.webOrigin,
              ...options.settings?.links,
            },
    },
  );
  const served = await serveGateway({
    gateway,
    port: config.port,
    host: config.host,
    forwardedHostHeader: config.forwardedHostHeader,
    log,
  });
  const timer = setInterval(() => {
    void gateway.sockets.check();
  }, options.checkEveryMs ?? SOCKET_CHECK_EVERY_MS);
  return {
    port: served.port,
    gateway,
    close: async () => {
      clearInterval(timer);
      await served.close();
    },
  };
}
