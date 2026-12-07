import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLog, flushTelemetry } from '@consola/logging';
import { relaySecrets, startRelay, startedWords, systemClock } from './compose.js';
import type { RunningRelay } from './compose.js';
import { ConfigError, loadConfig } from './config.js';
import type { RelayConfig } from './config.js';

// Beside package.json, from both `src/main.ts` (tsx) and `dist/main.js` (node).
const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

let config: RelayConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  // Every problem by its name: none quotes the secret.
  createLog({ service: 'relay' }).error('the relay cannot start', { problems: error.problems });
  process.exit(1);
}

const secrets = relaySecrets(config);
const log = createLog({ service: 'relay', secrets });

let running: RunningRelay;
try {
  running = await startRelay(config, { log, clock: systemClock, secrets });
} catch (error) {
  // A port in use, say: `CannotListen` names the door, its host and port, and nothing else of the
  // configuration. Any other cause is logged whole, scrubbed of the configuration's secret.
  log.error('the relay cannot start', { err: error });
  process.exit(1);
}

log.info(startedWords(running, config));

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  // Every session ends with its server's, and the calls held are reported, within the time.
  const forced = setTimeout(() => process.exit(1), 10_000);
  forced.unref();
  void running
    .close()
    .then(() => flushTelemetry())
    .then(() => process.exit(0));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
