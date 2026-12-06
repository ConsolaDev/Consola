import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CannotListen, startRelay, startedWords, systemClock } from './compose.js';
import type { RunningRelay } from './compose.js';
import { ConfigError, loadConfig } from './config.js';
import type { RelayConfig } from './config.js';

// Beside package.json, from both `src/main.ts` (tsx) and `dist/main.js` (node).
const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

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
  // A port in use, say: the door that failed, never anything else of the configuration. Any other
  // failure is said by its name alone, since its message could quote the configuration.
  cannotStart([
    error instanceof CannotListen
      ? error.message
      : `It failed as it started (${error instanceof Error ? error.name : 'unknown'}).`,
  ]);
}

console.info(startedWords(running, config));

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
