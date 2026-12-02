import { randomBytes } from 'node:crypto';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { Database } from './database.js';
import { schema } from './schema.js';

/**
 * The address of a Postgres a test may make databases in, from the environment, or undefined: then
 * the tests that need one are skipped. PGlite runs one transaction at a time, so what two
 * connections do to each other (a lock, a deadlock, a full pool) can only be seen here.
 */
export const TEST_POSTGRES_URL = process.env.CLOUD_API_TEST_POSTGRES_URL;

/** A pool of its own on a test's database, as one API process holds one. */
export type TestProcess = { db: Database; pool: pg.Pool };

export type TestPostgres = {
  /** Opens a pool of at most `max` connections on the database, as another API process would. */
  process(max?: number): TestProcess;
  /** Closes every pool opened, and drops the database. */
  close(): Promise<void>;
};

const statements: Promise<string[]> = generateMigration(
  generateDrizzleJson({}),
  generateDrizzleJson({ ...schema }),
);

/** A fresh database on `TEST_POSTGRES_URL` holding company's tables and no other, dropped by `close`. */
export async function openTestPostgres(): Promise<TestPostgres> {
  if (TEST_POSTGRES_URL === undefined) throw new Error('CLOUD_API_TEST_POSTGRES_URL is not set.');
  const name = `consola_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: TEST_POSTGRES_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(TEST_POSTGRES_URL);
  url.pathname = `/${name}`;
  const pools: pg.Pool[] = [];
  const process = (max = 10): TestProcess => {
    const pool = new pg.Pool({ connectionString: url.href, max, connectionTimeoutMillis: 10_000 });
    pools.push(pool);
    return { pool, db: drizzle(pool, { schema }) };
  };
  const { pool } = process(1);
  for (const statement of await statements) await pool.query(statement);
  return {
    process,
    async close() {
      await Promise.all(pools.map((each) => each.end()));
      await admin.query(`drop database ${name} with (force)`);
      await admin.end();
    },
  };
}
