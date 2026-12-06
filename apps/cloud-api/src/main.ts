import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { GITHUB_WEBHOOK_PATH } from './company/adapters/http/gitHubContract.js';
import { composeApi } from './compose.js';
import type { Api } from './compose.js';
import { ConfigError, hostInUrl, loadConfig } from './config.js';
import type { CloudConfig } from './config.js';
import { migrateDatabase, openDatabase } from './persistence/database.js';
import type { OpenDatabase } from './persistence/database.js';
import { describeStartupFailure } from './startupError.js';

// Beside package.json, from both `src/main.ts` (tsx) and `dist/main.js` (node).
const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

function cannotStart(problems: string[]): never {
  console.error(['Consola Cloud cannot start:', ...problems.map((p) => `  ${p}`)].join('\n'));
  process.exit(1);
}

let config: CloudConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  cannotStart(error.problems);
}

let database: OpenDatabase;
try {
  database = openDatabase(config.databaseUrl);
  await migrateDatabase(database);
} catch (error) {
  cannotStart([`The database could not be prepared: ${describeStartupFailure(error, config)}`]);
}

let api: Api;
try {
  api = await composeApi({ db: database, config });
} catch (error) {
  // A GitHub App key or a pass key that is not one is found here, not by the parser.
  if (!(error instanceof ConfigError)) throw error;
  cannotStart(error.problems);
}

const listenHost = hostInUrl(config.host);

const server = serve({ fetch: api.app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(
    `Consola Cloud API on http://${listenHost}:${info.port}, in ${config.region} (web origin ${config.publicUrl})`,
  );
  // How GitHub's webhooks get here in development: through a tunnel this process does not start.
  console.log(
    config.githubWebhookSecret === null
      ? 'GitHub webhooks are off: GITHUB_WEBHOOK_SECRET is not set (README, "Receive GitHub\'s webhooks").'
      : `GitHub webhooks on ${GITHUB_WEBHOOK_PATH}. Bring them here through a tunnel with ` +
          '`pnpm --filter @consola/cloud-api webhooks:tunnel`.',
  );
  console.log(
    config.runner === null
      ? 'No runner is configured: RUNNER_SECRET, PASS_PRIVATE_KEY and SESSION_SECRETS_KEY are unset.'
      : config.runner.mode.kind === 'socket'
        ? `Runners: the runner's socket, for workspace ${config.runner.mode.workspaceId} (RUNNER_WORKSPACE_ID).`
        : 'Runners: the shared pool (RUNNER_WORKSPACE_ID is unset).',
  );
  console.log(
    config.gateway === null
      ? "No session gateway is configured (GATEWAY_SECRET, SESSION_GATEWAY_URL): a pass names a session's host where its runner reported it."
      : `Session hosts are reached through the gateway, at ${config.gateway.addressTemplate}.`,
  );
});
// The runner's socket (`GET /api/runner`) is a WebSocket upgrade, which never reaches `fetch`.
api.injectWebSocket(server);
// The plugin marketplaces' daily round, every few minutes, one sync at a time.
const stopPluginSyncs = api.startPluginSyncs();

// Only a failure to start listening (the port in use, say); later server errors are not this.
function cannotListen(error: Error) {
  const reason = describeStartupFailure(error, config);
  cannotStart([`The API could not listen on ${listenHost}:${config.port}: ${reason}`]);
}
server.once('error', cannotListen);
server.once('listening', () => {
  server.off('error', cannotListen);
  // The pool's sweep starts once the app answers its runners, never before.
  api.pool?.startSweeping();
});

/** How often what has expired is swept. */
const SWEEP_EVERY_MS = 10 * 60 * 1000;
void api.sweep();
const sweeping = setInterval(() => void api.sweep(), SWEEP_EVERY_MS);

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(sweeping);
  stopPluginSyncs();
  // The server waits for every open socket, a runner's included, before it closes; the database
  // goes last, once nothing is left to ask it, a token's refresh under way included.
  api.closeRunnerSockets();
  // Held polls are answered 204 and the sweep's run in flight ends first, or a runner's poll would
  // hold the server open and a sweep would meet a closed database.
  const poolClosed = api.pool?.close() ?? Promise.resolve();
  server.close(() => {
    void Promise.all([poolClosed, api.settled()]).then(() => database.close());
  });
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
