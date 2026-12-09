// Writes demo agent runs for every workspace there is, so the web's Runs pages have something to
// show before a runner runs any: `pnpm --filter @consola/cloud-api db:seed`. Local only: it refuses
// any database but a PGlite folder (`seedRefusal`), and refuses to run while anything listens on
// this configuration's `PORT`, on loopback or on its `API_HOST` (`seedProbeHosts`), since PGlite
// takes one process per folder. That is all it can see: an API with the folder open on another
// port, or only on an address that is neither, is not noticed. PGlite's own `postmaster.pid` would
// not tell, as it is the same in every process and a killed one leaves it behind. The seed is never
// reachable over HTTP. It installs the code review team template in each workspace's first team,
// with demo agent runs of it, recorded once (`seedEveryWorkspace`). The workspaces and their
// members are read from accounts' `organization` and `member` (`createMembershipReader`), by id
// alone.

import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createLog } from '@consola/logging';
import { createMembershipReader } from './accounts/adapters/persistence/membershipReader.js';
import { createDrizzleStores } from './company/adapters/persistence/stores.js';
import { seedEveryWorkspace } from './company/application/seedDemoRuns.js';
import { CODE_REVIEW_TEAM_TEMPLATE } from './company/domain/factoryTemplates.js';
import {
  ConfigError,
  hostInUrl,
  loadConfig,
  secretsOf,
  seedProbeHosts,
  seedRefusal,
} from './config.js';
import type { CloudConfig } from './config.js';
import { migrateDatabase, openDatabase } from './persistence/database.js';

const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

/** What the seed says, with every secret its configuration holds scrubbed once it is read. */
let secrets: string[] = [];
const log = createLog({ service: 'cloud-api', secrets: () => secrets });

function refuse(why: string, fields: { problems?: string[] } = {}): never {
  log.error(`The demo seed did not run: ${why}`, fields);
  process.exit(1);
}

let config: CloudConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  refuse('the configuration is not valid.', { problems: error.problems });
}
secrets = secretsOf(config);

const refusal = seedRefusal(config.databaseUrl);
if (refusal !== null) refuse(refusal);

/**
 * Whether anything listens at `host`: the API with the folder open, most likely. A plain
 * connection, not a request: it takes an IPv6 zone, which no address does, and an API too busy to
 * answer still accepts it.
 */
function listens(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 1000 });
    const answer = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.once('connect', () => answer(true));
    socket.once('timeout', () => answer(false));
    socket.once('error', () => answer(false));
  });
}

const probes = await Promise.all(
  seedProbeHosts(config.host).map(async (host) => ({
    host,
    listening: await listens(host, config.port),
  })),
);
const found = probes.find((probe) => probe.listening);
if (found) {
  refuse(
    `something listens on ${hostInUrl(found.host)}:${config.port}, the API most likely. Stop it first: PGlite's folder takes one process at a time.`,
  );
}

const database = openDatabase(config.databaseUrl, log);
try {
  await migrateDatabase(database);
  const stores = createDrizzleStores(database.company);
  const seeded = await seedEveryWorkspace(
    {
      teams: stores.teams,
      factories: stores.factories,
      runs: stores.runs,
      sessions: stores.cloudSessions,
      membership: createMembershipReader(database.accounts),
    },
    Date.now(),
  );
  if (seeded.length === 0) {
    log.info(
      'There is no workspace yet: sign in to the web app and make one, with the API running, then stop it and seed again.',
    );
  }
  const template = `"${CODE_REVIEW_TEAM_TEMPLATE.name}"`;
  for (const { workspaceId, template: team, agentRuns } of seeded) {
    log.info(
      team.kind === 'taken'
        ? `${workspaceId}: ${template} is a factory of another team than the first; left alone.`
        : `${workspaceId}: ${template} ${team.kind === 'unchanged' ? 'already holds the template' : team.kind}, at version ${team.version}.`,
      { workspaceId },
    );
    if (agentRuns !== null) {
      log.info(
        `${workspaceId}: ${agentRuns.created} demo agent run(s) recorded, ${agentRuns.unchanged} already there, in Runs.`,
        { workspaceId },
      );
    }
  }
} finally {
  await database.close();
}
