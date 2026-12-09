import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLog, flushTelemetry } from '@consola/logging';
import { PassKeyInvalid } from './adapters/pass/passVerifier.js';
import { gatewaySecrets, startGateway } from './compose.js';
import type { RunningGateway } from './compose.js';
import { ConfigError, loadConfig } from './config.js';
import type { GatewayConfig } from './config.js';

// Beside package.json, from both `src/main.ts` (tsx) and `dist/main.js` (node).
const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

let config: GatewayConfig | undefined;
let running: RunningGateway | undefined;

// The one logger, which scrubs every secret the gateway holds from each line, read as it writes.
const log = createLog({
  service: 'session-gateway',
  secrets: () => (config === undefined ? [] : gatewaySecrets(config, running?.gateway)),
});

function cannotStart(problems: string[], err?: unknown): never {
  log.error('The session gateway cannot start', { problems, err });
  process.exit(1);
}

try {
  config = loadConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  cannotStart(error.problems);
}

try {
  running = await startGateway(config, { log });
} catch (error) {
  if (error instanceof PassKeyInvalid) cannotStart([error.message]);
  // The port in use, say: its code, and the cause, scrubbed by the logger.
  const code = (error as { code?: unknown }).code;
  cannotStart(
    [
      `It could not listen on ${config.host}:${config.port}${typeof code === 'string' ? ` (${code})` : ''}.`,
    ],
    error,
  );
}

log.info('Consola session gateway listening', {
  host: config.host,
  port: running.port,
  appDocuments: config.appDocuments !== null,
  links: config.links !== null,
  forwardedHost: config.forwardedHostHeader !== null,
});

const started = running;
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  // Every socket closes with 1001, which t3's client opens again once the gateway is back.
  const forced = setTimeout(() => process.exit(1), 10_000);
  forced.unref();
  void started
    .close()
    .then(() => flushTelemetry())
    .then(() => process.exit(0));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
