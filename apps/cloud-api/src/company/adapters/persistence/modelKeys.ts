import type { Harness } from '@consola/runner-protocol';
import { and, eq } from 'drizzle-orm';
import type { ModelKeyStore } from '../../application/ports.js';
import type { Database } from './database.js';
import { workspaceModelKeys } from './tables.js';

/** A workspace's model keys on one Drizzle database (`workspace_model_key`), each as sealed text. */
export function createModelKeyStore(db: Database): ModelKeyStore {
  const one = (workspaceId: string, harness: Harness) =>
    and(eq(workspaceModelKeys.workspaceId, workspaceId), eq(workspaceModelKeys.harness, harness));
  return {
    list(workspaceId) {
      return db
        .select()
        .from(workspaceModelKeys)
        .where(eq(workspaceModelKeys.workspaceId, workspaceId))
        .orderBy(workspaceModelKeys.harness);
    },
    async get(workspaceId, harness) {
      const [row] = await db.select().from(workspaceModelKeys).where(one(workspaceId, harness));
      return row ?? null;
    },
    async set(row) {
      await db
        .insert(workspaceModelKeys)
        .values(row)
        .onConflictDoUpdate({
          target: [workspaceModelKeys.workspaceId, workspaceModelKeys.harness],
          set: { sealed: row.sealed, setBy: row.setBy, setAt: row.setAt },
        });
    },
    async remove(workspaceId, harness) {
      const removed = await db
        .delete(workspaceModelKeys)
        .where(one(workspaceId, harness))
        .returning({ harness: workspaceModelKeys.harness });
      return removed.length > 0;
    },
  };
}
