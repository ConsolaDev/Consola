import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startRelay, systemClock } from './compose.js';
import type { RunningRelay } from './compose.js';
import { ConfigError, loadConfig } from './config.js';
import type { RelayConfig } from './config.js';

// Beside package.json, from both `src/main.ts` (tsx) and `dist/main.js` (node).
const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

/** A host and a port as an address names them: an IPv6 address in brackets. */
const where = (host: string, port: number): string =>
  `${host.includes(':') ? `[${host}]` : host}:${port}`;

function cannotStart(problems: string[]): never {
  console.error(['The relay cannot start:', ...problems.map((p) => `  ${p}`)].join('\n'));
  process.exit(1);
}

let config: RelayConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  cannotStart(error.problems);
}

let running: RunningRelay;
try {
  running = await startRelay(config, {
    log: (line) => console.error(`relay: ${line}`),
    clock: systemClock,
  });
} catch (error) {
  // A port in use, say: the error's code, never anything of the configuration.
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? ` (${error.code})`
      : '';
  cannotStart([
    `It could not listen on ${where(config.host, config.runPort)} and ${where(config.internalHost, config.internalPort)}${code}.`,
  ]);
}

console.info(
  `Consola relay: the run door on http://${where(config.host, running.runPort)}, the internal door on http://${where(config.internalHost, running.internalPort)}, for the API at ${config.apiUrl}${config.allowLoopback ? ' (loopback allowed)' : ''}`,
);

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  // Every session ends with its server's, and the calls held are reported, within the time.
  const forced = setTimeout(() => process.exit(1), 10_000);
  forced.unref();
  void running.close().then(() => process.exit(0));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
