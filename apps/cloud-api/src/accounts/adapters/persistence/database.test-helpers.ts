import { readdirSync, readFileSync } from 'node:fs';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { sql } from 'drizzle-orm';
import { openMemoryDatabase } from './database.js';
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

/** A fresh in-memory database holding accounts' tables, and nothing else. */
export async function openTestDatabase(): Promise<OpenDatabase> {
  const opened = openMemoryDatabase();
  await createAccountTables(opened.db);
  return opened;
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
