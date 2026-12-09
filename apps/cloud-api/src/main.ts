import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLog } from '@consola/logging';
import type { Log } from '@consola/logging';
import { serve } from '@hono/node-server';
import { GITHUB_WEBHOOK_PATH } from './company/adapters/http/gitHubContract.js';
import { composeApi } from './compose.js';
import type { Api } from './compose.js';
import { ConfigError, hostInUrl, loadConfig, secretsOf } from './config.js';
import type { CloudConfig } from './config.js';
import { migrateDatabase, openDatabase } from './persistence/database.js';
import type { OpenDatabase } from './persistence/database.js';
import { describeStartupFailure } from './startupError.js';

// Beside package.json, from both `src/main.ts` (tsx) and `dist/main.js` (node).
const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

/** Logs why the API cannot start, with the failure's cause as `err` when there is one, and ends. */
function cannotStart(log: Log, problems: string[], error?: unknown): never {
  log.error(
    'Consola Cloud cannot start.',
    error === undefined ? { problems } : { problems, err: error },
  );
  process.exit(1);
}

let config: CloudConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  // A configuration problem never quotes a value, so this logger needs no secrets.
  cannotStart(createLog({ service: 'cloud-api' }), error.problems);
}

/** What `main.ts` says: the startup lines, and why the API cannot start or listen. */
const configured = secretsOf(config);
const log = createLog({ service: 'cloud-api', secrets: () => configured });

let database: OpenDatabase;
try {
  database = openDatabase(config.databaseUrl, log);
  await migrateDatabase(database);
} catch (error) {
  const reason = describeStartupFailure(error, config);
  cannotStart(log, [`The database could not be prepared: ${reason}`], error);
}

let api: Api;
try {
  api = await composeApi({ db: database, config });
} catch (error) {
  // A GitHub App key or a pass key that is not one is found here, not by the parser.
  if (!(error instanceof ConfigError)) throw error;
  cannotStart(log, error.problems);
}

const listenHost = hostInUrl(config.host);

const server = serve({ fetch: api.app.fetch, hostname: config.host, port: config.port }, (info) => {
  log.info(
    `Consola Cloud API on http://${listenHost}:${info.port}, in ${config.region} (web origin ${config.publicUrl})`,
    { port: info.port },
  );
  // How GitHub's webhooks get here in development: through a tunnel this process does not start.
  log.info(
    config.githubWebhookSecret === null
      ? 'GitHub webhooks are off: GITHUB_WEBHOOK_SECRET is not set (README, "Receive GitHub\'s webhooks").'
      : `GitHub webhooks on ${GITHUB_WEBHOOK_PATH}. Bring them here through a tunnel with ` +
          '`pnpm --filter @consola/cloud-api webhooks:tunnel`.',
  );
  log.info(
    config.runner === null
      ? 'No runner is configured: RUNNER_SECRET, PASS_PRIVATE_KEY and SESSION_SECRETS_KEY are unset.'
      : 'Runners: the shared pool.',
  );
  log.info(
    config.gateway === null
      ? "No session gateway is configured (GATEWAY_SECRET, SESSION_GATEWAY_URL): a pass names a session's host where its runner reported it."
      : `Session hosts are reached through the gateway, at ${config.gateway.addressTemplate}.`,
  );
});
// The plugin marketplaces' daily round, every few minutes, one sync at a time.
const stopPluginSyncs = api.startPluginSyncs();
// Only a failure to start listening (the port in use, say); later server errors are not this.
function cannotListen(error: Error) {
  const reason = describeStartupFailure(error, config);
  cannotStart(log, [`The API could not listen on ${listenHost}:${config.port}: ${reason}`], error);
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
  // Held polls are answered 204 and the sweep's run in flight ends first, or a runner's poll would
  // hold the server open and a sweep would meet a closed database. The database goes last, once
  // nothing is left to ask it, a token's refresh under way included.
  const poolClosed = api.pool?.close() ?? Promise.resolve();
  server.close(() => {
    void Promise.all([poolClosed, api.settled()]).then(() => database.close());
  });
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
