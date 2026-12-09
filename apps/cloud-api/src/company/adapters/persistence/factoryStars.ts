import { and, asc, eq } from 'drizzle-orm';
import type { FactoryStarStore } from '../../application/ports.js';
import type { Database } from './database.js';
import { FOREIGN_KEY_VIOLATION, failedWith } from './sqlState.js';
import { factoryStars } from './tables.js';

const starOf = (workspaceId: string, personId: string, factoryId: string) =>
  and(
    eq(factoryStars.workspaceId, workspaceId),
    eq(factoryStars.personId, personId),
    eq(factoryStars.factoryId, factoryId),
  );

/** The factories each person starred, on `factory_star`. */
export function createFactoryStarStore(db: Database): FactoryStarStore {
  return {
    async starredBy(workspaceId, personId) {
      const rows = await db
        .select({ factoryId: factoryStars.factoryId, starredAt: factoryStars.starredAt })
        .from(factoryStars)
        .where(and(eq(factoryStars.workspaceId, workspaceId), eq(factoryStars.personId, personId)))
        .orderBy(asc(factoryStars.starredAt), asc(factoryStars.factoryId));
      return new Map(rows.map((row) => [row.factoryId, row.starredAt.toISOString()]));
    },

    async star(workspaceId, personId, factoryId) {
      try {
        // A star already there keeps when it was first starred.
        await db
          .insert(factoryStars)
          .values({ workspaceId, personId, factoryId })
          .onConflictDoNothing();
        return 'starred';
      } catch (error) {
        // The one key a star points along: its factory, in its workspace.
        if (failedWith(error, FOREIGN_KEY_VIOLATION)) return 'not-found';
        throw error;
      }
    },

    async unstar(workspaceId, personId, factoryId) {
      await db.delete(factoryStars).where(starOf(workspaceId, personId, factoryId));
    },
  };
}
