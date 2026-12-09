// Read only by the Better Auth schema CLI (`pnpm --filter @consola/cloud-api auth:generate`),
// which needs an auth configuration to know which tables to describe. It builds the service's
// own `createAuth`, so the schema follows what runs. Nothing here runs in the service, and none
// of these values is real.
import { openMemoryDatabase } from '../persistence/database.js';
import { createDrizzleStores } from '../persistence/stores.js';
import { createAuth } from './betterAuth.js';
import type { AuthSettings } from './betterAuth.js';
import type { Log } from '../../application/ports.js';

/** The schema CLI sends nothing, so nothing is logged. */
const quiet: Log = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => quiet,
};

const placeholder: AuthSettings = {
  authSecret: 'placeholder-secret-for-the-schema-cli-only',
  publicUrl: 'http://localhost:5175',
  google: { clientId: 'placeholder', clientSecret: 'placeholder' },
  githubSignIn: null,
  trustedProxies: [],
  allowedEmailDomains: null,
};

const { db } = openMemoryDatabase();
const stores = createDrizzleStores(db);

export const auth = createAuth({
  db,
  config: placeholder,
  people: stores.people,
  memberships: stores.memberships,
  sessions: stores.sessions,
  // A mailer, so the schema holds what an emailed code needs too (Better Auth's `verification`).
  mailer: { send: async () => 'failed' },
  log: quiet,
});
