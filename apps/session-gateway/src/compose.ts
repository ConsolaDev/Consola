import { createAddressTags } from './adapters/address/addressTags.js';
import { createAppDocuments, createSessionApi } from './adapters/api/sessionApi.js';
import { serveGateway } from './adapters/node/server.js';
import { createGrantVerifier, createPassVerifier } from './adapters/pass/passVerifier.js';
import { fetchUpstream } from './adapters/upstream/upstream.js';
import { createGateway } from './application/gateway.js';
import type { Gateway, GatewaySettings } from './application/gateway.js';
import type { Clock, Log } from './application/ports.js';
import type { GatewayConfig } from './config.js';
import { SOCKET_CHECK_EVERY_MS } from './domain/limits.js';

/** The machine's clock. */
export const systemClock: Clock = { nowMs: () => Date.now() };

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
 * The tests build through it too, on port 0, so they test the wiring that runs.
 */
export async function startGateway(
  config: GatewayConfig,
  options: {
    log?: Log;
    clock?: Clock;
    checkEveryMs?: number;
    settings?: Omit<GatewaySettings, 'hostSuffix'>;
  } = {},
): Promise<RunningGateway> {
  const log = options.log ?? ((line: string) => console.error(`session-gateway: ${line}`));
  const clock = options.clock ?? systemClock;
  const gateway = createGateway(
    {
      api: createSessionApi({ apiUrl: config.apiUrl, secret: config.secret }),
      passes: await createPassVerifier(config.passPublicKey),
      addresses: await createAddressTags(config.secret),
      upstream: fetchUpstream(),
      documents: createAppDocuments({ apiUrl: config.apiUrl, secret: config.secret }),
      grants: await createGrantVerifier(config.passPublicKey),
      clock,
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
    },
  );
  const served = await serveGateway({ gateway, port: config.port, host: config.host, log });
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
