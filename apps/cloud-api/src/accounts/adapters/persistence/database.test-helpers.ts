import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import type { Database, OpenDatabase } from './database.js';
import { schema } from './schema.js';

// For tests only, and never imported by the service.

let statements: Promise<string[]> | undefined;

/**
 * Makes accounts' tables in `db`, straight from `schema`, as drizzle-kit writes them into the
 * app's one migration chain. Accounts' tests stand on accounts' tables alone, whatever else the
 * chain holds, so they never wait on another part's tables or migrations.
 */
export async function createAccountTables(db: Database): Promise<void> {
  statements ??= generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  for (const statement of await statements) await db.execute(sql.raw(statement));
}

/**
 * The data of an in-memory database holding accounts' tables, made once in each test process, so
 * each database a test opens loads it rather than starting Postgres from nothing (its `initdb`,
 * about half a second, most of what a test costs) and making the tables again.
 */
let tablesData: Promise<File | Blob> | undefined;

function accountTablesData(): Promise<File | Blob> {
  tablesData ??= (async () => {
    const client = new PGlite();
    try {
      await createAccountTables(drizzle(client, { schema }));
      return await client.dumpDataDir('none');
    } finally {
      await client.close();
    }
  })();
  return tablesData;
}

/**
 * A fresh in-memory database holding accounts' tables, and nothing else: a database of its own,
 * loaded from the same empty tables (`accountTablesData`).
 */
export async function openTestDatabase(): Promise<OpenDatabase> {
  const client = new PGlite({ loadDataDir: await accountTablesData() });
  return { db: drizzle(client, { schema }), close: () => client.close() };
}

/** The app's one migration chain, `drizzle/`. */
const MIGRATIONS_FOLDER = new URL('../../../../drizzle/', import.meta.url);

/**
 * Makes, in `db`, an index only the chain makes (one Better Auth's generator cannot write, so the
 * schema does not hold it: `ONLY_IN_THE_CHAIN` in `src/persistence/database.test.ts`), with the
 * very statement its migration holds, for a test of what the index refuses. Throws when no
 * migration makes it.
 */
export async function createChainIndex(db: Database, name: string): Promise<void> {
  const made = readdirSync(MIGRATIONS_FOLDER)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .flatMap((file) =>
      readFileSync(new URL(file, MIGRATIONS_FOLDER), 'utf8').split('--> statement-breakpoint'),
    )
    .map((statement) =>
      statement
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .find(
      (statement) =>
        /^create unique index|^create index/i.test(statement) && statement.includes(`"${name}"`),
    );
  if (!made) throw new Error(`No migration makes the index ${name}.`);
  await db.execute(sql.raw(made));
}
