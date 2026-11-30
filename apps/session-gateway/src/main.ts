import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PassKeyInvalid } from './adapters/pass/passVerifier.js';
import { startGateway } from './compose.js';
import type { RunningGateway } from './compose.js';
import { ConfigError, loadConfig } from './config.js';
import type { GatewayConfig } from './config.js';

// Beside package.json, from both `src/main.ts` (tsx) and `dist/main.js` (node).
const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

function cannotStart(problems: string[]): never {
  console.error(['The session gateway cannot start:', ...problems.map((p) => `  ${p}`)].join('\n'));
  process.exit(1);
}

let config: GatewayConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  cannotStart(error.problems);
}

let running: RunningGateway;
try {
  running = await startGateway(config);
} catch (error) {
  if (error instanceof PassKeyInvalid) cannotStart([error.message]);
  // The port in use, say: the error's code, never anything of the configuration.
  const code = (error as { code?: unknown }).code;
  cannotStart([
    `It could not listen on ${config.host}:${config.port}${typeof code === 'string' ? ` (${code})` : ''}.`,
  ]);
}

console.info(
  `Consola session gateway on http://${config.host}:${running.port}, serving ${config.addressTemplate}${
    config.appDocuments === null
      ? ''
      : ` and app documents at ${config.appDocuments.template} for ${config.appDocuments.webOrigin}`
  }${
    config.links === null
      ? ''
      : ` and sandbox links at ${config.links.template}, granted at ${config.links.webOrigin}`
  } for the API at ${config.apiUrl}`,
);

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  // Every socket closes with 1001, which t3's client opens again once the gateway is back.
  const forced = setTimeout(() => process.exit(1), 10_000);
  forced.unref();
  void running.close().then(() => process.exit(0));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
