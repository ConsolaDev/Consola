import { eq } from 'drizzle-orm';
import type { PreferencesStore } from '../../application/ports.js';
import { DEFAULT_THEME, isTheme } from '../../domain/preferences.js';
import type { Database } from './database.js';
import { schema } from './schema.js';

/**
 * People's own settings, in `person_preference`. A theme read back that is not one of the set
 * (written by a build that knew another) is the default, never an answer the contract refuses.
 */
export function createPreferencesStore(db: Database): PreferencesStore {
  const table = schema.personPreferences;
  return {
    async of(userId) {
      const [row] = await db
        .select({ theme: table.theme })
        .from(table)
        .where(eq(table.userId, userId));
      return { theme: row && isTheme(row.theme) ? row.theme : DEFAULT_THEME };
    },

    async setTheme({ userId, theme }) {
      const updatedAt = new Date();
      await db
        .insert(table)
        .values({ userId, theme, updatedAt })
        .onConflictDoUpdate({ target: table.userId, set: { theme, updatedAt } });
    },
  };
}
