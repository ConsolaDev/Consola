import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Log } from '@consola/logging';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import pg from 'pg';
import type {
  Database as AccountsDatabase,
  Transaction as AccountsTransaction,
} from '../accounts/adapters/persistence/database.js';
import type { InvitationHooks } from '../accounts/adapters/persistence/invitationStore.js';
import type {
  LeftWorkspace,
  RemovalHooks,
} from '../accounts/adapters/persistence/membershipWrites.js';
import { schema as accountsSchema } from '../accounts/adapters/persistence/schema.js';
import type { WorkspaceStoreHooks } from '../accounts/adapters/persistence/workspaceStore.js';
import type { Database as CatalogDatabase } from '../catalog/adapters/persistence/database.js';
import { schema as catalogSchema } from '../catalog/adapters/persistence/schema.js';
import type {
  Database as CompanyDatabase,
  Transaction as CompanyTransaction,
} from '../company/adapters/persistence/database.js';
import * as gitHubTables from '../company/adapters/persistence/gitHubTables.js';
import {
  dropInvitationTeams,
  holdInvitationTeams,
} from '../company/adapters/persistence/invitationTeams.js';
import { joinWorkspace, leaveWorkspace } from '../company/adapters/persistence/membership.js';
import type { SignInsForgotten } from '../company/adapters/persistence/membership.js';
import { schema as companySchema } from '../company/adapters/persistence/schema.js';
import { openWorkspace } from '../company/adapters/persistence/teams.js';

/**
 * Every table the app holds, every part's: the one schema, put together only here, where every
 * part's tables are visible. `drizzle.config.ts` generates the one migration chain (`drizzle/`)
 * from the same files, and `src/rules.test.ts` checks it against the two rules. No store is typed
 * over it: each part types its own over its own tables alone.
 */
export const SCHEMA = { ...accountsSchema, ...companySchema, ...gitHubTables, ...catalogSchema };

/**
 * The one database, as each part reads and writes it: a Drizzle instance per part, each typed
 * over that part's own tables, on one client. So the parts share every connection and every
 * transaction, and none sees another's tables in its types.
 */
export type AppDatabase = {
  accounts: AccountsDatabase;
  company: CompanyDatabase;
  catalog: CatalogDatabase;
};

export type OpenDatabase = AppDatabase & { close(): Promise<void> };

// The app's one migration chain, which holds every part's tables. Resolves from both
// `src/persistence` and `dist/persistence`.
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

const PGLITE_PREFIX = 'pglite:';

/** How each database this module opened is migrated, by the client it was opened on. */
const migrators = new WeakMap<object, () => Promise<void>>();

/**
 * How long a query waits for a connection: one the pool opens (Postgres not answering), or one of
 * its ten coming free (all of them busy). Without it a query waits as long as Cloud Run lets the
 * request run, so a wedged database would show as requests that hang, not as errors that say why.
 */
export const CONNECT_TIMEOUT_MS = 5000;

type Connected = (
  error: Error | undefined,
  client: pg.PoolClient | undefined,
  done: (release?: unknown) => void,
) => void;

const noConnection = (cause: unknown) =>
  new Error(
    'Could not get a database connection: the database is not answering, or every pooled connection is busy.',
    { cause },
  );

/**
 * pg's pool, but a connection it cannot get, in `CONNECT_TIMEOUT_MS` or at all, fails in words,
 * pg's own error its cause. pg's `query` gets its connection through `connect` too, so every query
 * fails so, a transaction's included. pg's error may name the host it could not reach, never the
 * password or the address as written, which the logger scrubs besides (`secretsOf`).
 */
class DatabasePool extends pg.Pool {
  override connect(): Promise<pg.PoolClient>;
  override connect(callback: Connected): void;
  override connect(callback?: Connected): Promise<pg.PoolClient> | undefined {
    if (!callback) {
      return super.connect().catch((error: unknown) => {
        throw noConnection(error);
      });
    }
    super.connect((error, client, done) =>
      callback(error ? noConnection(error) : undefined, client, done),
    );
    return undefined;
  }
}

/**
 * Opens the database `url` names: `pglite:memory`, `pglite:<folder>` (made if missing), or
 * `postgres://` / `postgresql://`, which a pool serves, logging to `log` a connection it loses and
 * failing a query that gets no connection in `CONNECT_TIMEOUT_MS`. Nothing is migrated yet
 * (`migrateDatabase`).
 */
export function openDatabase(url: string, log: Pick<Log, 'warn'>): OpenDatabase {
  if (url.startsWith(PGLITE_PREFIX)) {
    const location = url.slice(PGLITE_PREFIX.length);
    if (location === '') throw new Error('A pglite: database needs "memory" or a folder path.');
    if (location === 'memory') return openPgliteDatabase(new PGlite());
    mkdirSync(dirname(location), { recursive: true });
    return openPgliteDatabase(new PGlite(location));
  }

  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    const pool = new DatabasePool({
      connectionString: url,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    });
    // An idle connection that breaks (Postgres restarting, say) is logged here, its cause as
    // `err`, and an unheard 'error' would end the process. The pool opens a new connection when
    // next asked.
    pool.on('error', (error) => {
      log.warn('A database connection was lost.', { err: error });
    });
    const opened: OpenDatabase = {
      accounts: drizzleNodePg(pool, { schema: accountsSchema }),
      company: drizzleNodePg(pool, { schema: companySchema }),
      catalog: drizzleNodePg(pool, { schema: catalogSchema }),
      close: () => pool.end(),
    };
    migrators.set(opened, () =>
      migrateNodePg(drizzleNodePg(pool), { migrationsFolder: MIGRATIONS_FOLDER }),
    );
    return opened;
  }

  const scheme = url.split(':')[0] ?? url;
  throw new Error(
    `Unsupported database scheme "${scheme}". Use pglite:memory, pglite:<path>, postgres:// or postgresql://.`,
  );
}

/**
 * The one database on a PGlite client already made, as `openDatabase` opens a `pglite:` one. The
 * HTTP suites hand it a client loaded from a migrated database's data (`src/testing/harness.ts`),
 * since starting Postgres afresh for every test is most of what a test costs.
 */
export function openPgliteDatabase(client: PGlite): OpenDatabase {
  const opened: OpenDatabase = {
    accounts: drizzlePglite(client, { schema: accountsSchema }),
    company: drizzlePglite(client, { schema: companySchema }),
    catalog: drizzlePglite(client, { schema: catalogSchema }),
    close: () => client.close(),
  };
  migrators.set(opened, () =>
    migratePglite(drizzlePglite(client), { migrationsFolder: MIGRATIONS_FOLDER }),
  );
  return opened;
}

/** Applies every migration of the one chain the database does not have yet. */
export async function migrateDatabase(database: OpenDatabase): Promise<void> {
  const migrate = migrators.get(database);
  if (!migrate) throw new Error('This database was not opened with openDatabase.');
  await migrate();
}

/**
 * The one cast of a transaction, for company's side of a change accounts makes: accounts opened
 * it, typed over accounts' tables, and company writes its own tables in it. Both parts' Drizzle
 * instances are on one client (above), so it is a transaction on the one database whatever its
 * type says, and company's hooks build their queries from company's tables alone, never through
 * the schema's relational queries.
 */
const inCompany = (tx: AccountsTransaction): CompanyTransaction =>
  tx as unknown as CompanyTransaction;

/**
 * What accounts' workspace store runs inside the transaction that makes a workspace: company's
 * `openWorkspace`, which makes its first team with the owner in it, so a workspace is born whole
 * or not at all.
 */
export const workspaceOpening: WorkspaceStoreHooks = {
  onCreated: (tx, opened) => openWorkspace(inCompany(tx), opened),
};

/**
 * What accounts runs inside the transactions that change who is, or will be, in a workspace,
 * each on accounts' own transaction:
 *
 * - taking a person out of it (a removal, or their leaving, `MembershipWrites`): company's
 *   `leaveWorkspace`, which takes them out of every team there, drops their Slack links there and
 *   forgets their sign-ins to its MCP connections (handing `forgot` what went), so nothing there
 *   is or acts as someone the workspace no longer has, and a failure leaves it all;
 * - inviting someone (`InvitationStore.create`): company's `holdInvitationTeams`, which holds the
 *   teams they join with it, and answers a team the workspace does not have, which undoes the
 *   invitation;
 * - closing an invitation nobody joins by (`InvitationStore.revoke`, `decline`, and an `accept` by
 *   someone who is a member already): company's `dropInvitationTeams`, which lets go of the teams
 *   it held, so no team shows an invitation nobody can accept;
 * - joining by an invitation (`InvitationStore.accept`): company's `joinWorkspace`, which takes
 *   out anything left of the person there from an earlier stay, puts them in the first team and
 *   in every team the invitation held, and lets go of the holds, so they join with their teams
 *   or not at all.
 */
export const membershipChanges: Omit<RemovalHooks & InvitationHooks, 'onLeft'> & {
  onLeft(tx: AccountsTransaction, left: LeftWorkspace, forgot?: SignInsForgotten): Promise<void>;
} = {
  onLeft: (tx, left, forgot) => leaveWorkspace(inCompany(tx), left, forgot),
  onInvited: (tx, held) => holdInvitationTeams(inCompany(tx), held),
  onInvitationClosed: (tx, closed) => dropInvitationTeams(inCompany(tx), closed),
  onJoined: (tx, joined) => joinWorkspace(inCompany(tx), joined),
};
