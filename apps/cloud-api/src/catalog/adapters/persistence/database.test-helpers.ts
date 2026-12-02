import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import type { Database } from './database.js';
import { schema } from './schema.js';

/** A database of the catalog's tables alone, in memory, for its tests. */
export async function openCatalogDatabase(): Promise<{ db: Database; close(): Promise<void> }> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const statements = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  for (const statement of statements) await db.execute(sql.raw(statement));
  return { db, close: () => client.close() };
}
