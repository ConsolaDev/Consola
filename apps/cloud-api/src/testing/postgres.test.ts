import { readFileSync } from 'node:fs';
import { memoryLog } from '@consola/logging/testing';
import { getTableName, is, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { migrateDatabase, openDatabase, SCHEMA } from '../persistence/database.js';
import type { OpenDatabase } from '../persistence/database.js';
import { localServer, TEST_DATABASE_URL, testDatabase } from './postgres.js';

const { log } = memoryLog();

async function rowsOf<Row>(database: OpenDatabase, query: SQL): Promise<Row[]> {
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the Database type's raw results are `unknown`; a type argument cannot name the rows
  return ((await database.accounts.execute(query)) as unknown as { rows: Row[] }).rows;
}

/** What the one schema holds: its tables, and Better Auth's relations between them. */
const declared: unknown[] = Object.values(SCHEMA);

/** Every table the one schema declares, by its name in the database. */
const declaredTables = declared
  .flatMap((value) => (is(value, PgTable) ? [getTableName(value)] : []))
  .sort();

/** How many migrations the chain holds. */
const chainLength = (
  JSON.parse(
    readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
  ) as { entries: unknown[] }
).entries.length;

describe("the tests' Postgres", () => {
  it('is a server on this machine, never one anywhere else', () => {
    expect(localServer('postgres://ci:ci@localhost:5432/postgres').hostname).toBe('localhost');
    expect(localServer('postgresql://ci:ci@127.0.0.1:5432/postgres').hostname).toBe('127.0.0.1');
    for (const elsewhere of [
      'postgres://ci:ci@db.sprocket.test:5432/consola_cloud',
      'postgres://ci:ci@10.0.0.5/consola_cloud',
      // `pg` would connect to the query's host, not the address's.
      'postgres://ci:ci@localhost/postgres?host=db.sprocket.test',
      'postgres://ci:ci@localhost/postgres?hostaddr=10.0.0.5',
      'pglite:memory',
    ]) {
      expect(() => localServer(elsewhere), elsewhere).toThrow(/on this machine/);
    }
  });
});

// Only with a TEST_DATABASE_URL, as CI's "API on Postgres" job gives: the migrations, through the
// path the service takes (`openDatabase` on a postgres:// address, then `migrateDatabase`), on
// the version of Postgres production runs.
describe.skipIf(!TEST_DATABASE_URL)('the one database on Postgres', () => {
  const server = TEST_DATABASE_URL ?? '';

  it('is Postgres 18, the major version production runs', async () => {
    const opened = testDatabase(server);
    await opened.create();
    const database = openDatabase(opened.url, log);
    try {
      const [row] = await rowsOf<{ version: number }>(
        database,
        sql`select current_setting('server_version_num')::int as version`,
      );
      expect(Math.floor((row?.version ?? 0) / 10_000)).toBe(18);
    } finally {
      await database.close();
      await opened.drop();
    }
  });

  it('migrates an empty database to every table the schema declares, and again changes nothing', async () => {
    const opened = testDatabase(server, { empty: true });
    await opened.create();
    const database = openDatabase(opened.url, log);
    try {
      await migrateDatabase(database);
      const tables = () =>
        rowsOf<{ table_name: string }>(
          database,
          sql`select table_name from information_schema.tables where table_schema = 'public'`,
        ).then((rows) => rows.map((row) => row.table_name).sort());
      const applied = () =>
        rowsOf<{ count: number }>(
          database,
          sql`select count(*)::int as count from drizzle.__drizzle_migrations`,
        ).then(([row]) => row?.count);
      expect(await tables()).toEqual(declaredTables);
      expect(await applied()).toBe(chainLength);

      await migrateDatabase(database);
      expect(await tables()).toEqual(declaredTables);
      expect(await applied()).toBe(chainLength);
    } finally {
      await database.close();
      await opened.drop();
    }
  });
});
