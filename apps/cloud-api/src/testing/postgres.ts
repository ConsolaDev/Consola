// The HTTP suites on a real Postgres, as the service runs on one, rather than on PGlite: when
// TEST_DATABASE_URL names a Postgres on this machine, every app the harness starts runs on a
// database of its own there, a copy of one the chain migrated once for the whole run. CI's
// "API on Postgres" job runs them so on Postgres 18, production's version. With no
// TEST_DATABASE_URL, every suite runs on PGlite. For tests only.

import { randomUUID } from 'node:crypto';
import { memoryLog } from '@consola/logging/testing';
import pg from 'pg';
import { migrateDatabase, openDatabase } from '../persistence/database.js';

/** The Postgres server the tests may use, or none: a throwaway one on this machine, never more. */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || undefined;

/** The database the chain migrates once for each run, which every test's is copied from. */
const TEMPLATE = 'cloud_api_template';

/** The start of each test database's name, so a run drops its own and nothing else. */
const PREFIX = 'cloud_api_test_';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The server `url` names, which must be a Postgres on this machine: the tests make and drop
 * databases there, so they never reach one anywhere else, production's least of all. It takes no
 * query, since `pg` reads a `host` or `hostaddr` there over the address's own host.
 */
export function localServer(url: string): URL {
  const parsed = new URL(url);
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    !LOCAL_HOSTS.has(parsed.hostname) ||
    parsed.search !== ''
  ) {
    throw new Error(
      'TEST_DATABASE_URL must be a postgres:// address on this machine (localhost), with no query, since the tests make and drop databases there.',
    );
  }
  return parsed;
}

/** The address of the database `name` on the server `server` names. */
function databaseAt(server: string, name: string): string {
  const url = localServer(server);
  url.pathname = `/${name}`;
  return url.toString();
}

/** Hands `run` a connection of its own to the database `server` names, and closes it after. */
async function onServer<T>(server: string, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: localServer(server).toString() });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Drops the template and every test database a run made, this one's or one that stopped short. */
function dropAll(server: string): Promise<void> {
  return onServer(server, async (client) => {
    const { rows } = await client.query<{ datname: string }>(
      'select datname from pg_database where starts_with(datname, $1) or datname = $2',
      [PREFIX, TEMPLATE],
    );
    for (const { datname } of rows) {
      await client.query(`drop database if exists "${datname}" with (force)`);
    }
  });
}

/**
 * Vitest's global setup (`vitest.config.ts`), once for each run: with a TEST_DATABASE_URL, it
 * makes the template afresh and migrates it through `openDatabase` and `migrateDatabase`, as
 * `main.ts` migrates production's. It returns the teardown, which drops every database the run
 * made. With none, it does nothing.
 */
export async function setup(): Promise<(() => Promise<void>) | undefined> {
  const server = TEST_DATABASE_URL;
  if (!server) return undefined;
  await dropAll(server);
  await onServer(server, (client) => client.query(`create database "${TEMPLATE}"`));
  const template = openDatabase(databaseAt(server, TEMPLATE), memoryLog().log);
  try {
    await migrateDatabase(template);
  } finally {
    // No copy can be made while a connection to the template is open.
    await template.close();
  }
  return () => dropAll(server);
}

/** A database of a test's own on the server, made by `create` and gone after `drop`. */
export type TestDatabase = { url: string; create(): Promise<void>; drop(): Promise<void> };

/**
 * A database of its own on `server`, a copy of the migrated template, so a test starts with
 * every table and no row, as it does on PGlite; or, `empty`, one with no table at all, for a test
 * of the migrations themselves. Its address is known before it is made.
 */
export function testDatabase(server: string, options: { empty?: boolean } = {}): TestDatabase {
  const name = `${PREFIX}${randomUUID().replaceAll('-', '')}`;
  const from = options.empty ? '' : ` template "${TEMPLATE}"`;
  return {
    url: databaseAt(server, name),
    create: async () => {
      await onServer(server, (client) => client.query(`create database "${name}"${from}`));
    },
    drop: async () => {
      await onServer(server, (client) =>
        client.query(`drop database if exists "${name}" with (force)`),
      );
    },
  };
}
