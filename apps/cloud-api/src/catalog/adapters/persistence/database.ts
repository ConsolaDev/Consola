import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { schema } from './schema.js';

/**
 * The catalog's view of the app's one database: either driver, through drizzle's one query
 * builder and `.transaction`, typed over the catalog's tables alone. The composition opens the
 * database and migrates its one chain (`src/persistence/database.ts`), and hands the catalog this.
 */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

/** A transaction on either driver, as `Database.transaction` hands it to its callback. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
