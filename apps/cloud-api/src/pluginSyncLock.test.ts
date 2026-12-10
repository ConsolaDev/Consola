import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { describe, expect, it } from 'vitest';
import { schema as catalogSchema } from './catalog/adapters/persistence/schema.js';
import { withPluginSyncLock } from './compose.js';
import type { AppDatabase } from './persistence/database.js';

/** Simulates a multi-connection Postgres pool implementing session-level advisory locks. */
function fakeAdvisoryPool(options: { failUnlock?: boolean } = {}) {
  const heldBy = new Map<string, number>();
  let nextClientId = 0;
  const released: Array<{ id: number; destroy: boolean }> = [];
  const queries: Array<{ id: number; sql: string; values: unknown[] }> = [];

  const pool = {
    async connect() {
      const id = ++nextClientId;
      return {
        async query(text: string, values: unknown[] = []) {
          queries.push({ id, sql: text, values });
          const key = values.join(':');
          if (text.includes('pg_try_advisory_lock')) {
            const owner = heldBy.get(key);
            if (owner === undefined || owner === id) {
              heldBy.set(key, id);
              return { rows: [{ locked: true }] };
            }
            return { rows: [{ locked: false }] };
          }
          if (text.includes('pg_advisory_unlock')) {
            if (options.failUnlock) throw new Error('connection lost');
            if (heldBy.get(key) === id) {
              heldBy.delete(key);
              return { rows: [{ unlocked: true }] };
            }
            return { rows: [{ unlocked: false }] };
          }
          return { rows: [] };
        },
        release(destroy?: boolean | Error) {
          released.push({ id, destroy: Boolean(destroy) });
          if (destroy) {
            for (const [key, owner] of heldBy) {
              if (owner === id) heldBy.delete(key);
            }
          }
        },
      };
    },
  };

  const db = { $client: pool } as unknown as AppDatabase['catalog'];
  return { db, heldBy, released, queries };
}

describe('withPluginSyncLock', () => {
  it('runs work while holding the advisory lock and skips overlapping replicas quietly', async () => {
    const { db, heldBy, released } = fakeAdvisoryPool();
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let finishFirst!: () => void;
    const firstDone = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });

    const ran: string[] = [];
    const replica1 = withPluginSyncLock(db, async () => {
      ran.push('replica-1');
      releaseFirst();
      await firstDone;
    });

    await firstEntered;
    expect(heldBy.size).toBe(1);

    // Overlapping tick on a second replica skips quietly without running work.
    const replica2Result = await withPluginSyncLock(db, async () => {
      ran.push('replica-2');
    });
    expect(replica2Result).toBe(false);
    expect(ran).toEqual(['replica-1']);
    expect(heldBy.size).toBe(1);

    finishFirst();
    expect(await replica1).toBe(true);
    expect(heldBy.size).toBe(0);
    expect(released).toEqual([
      { id: 2, destroy: false },
      { id: 1, destroy: false },
    ]);

    // Once released, the next tick acquires the lock and runs.
    const replica3Result = await withPluginSyncLock(db, async () => {
      ran.push('replica-3');
    });
    expect(replica3Result).toBe(true);
    expect(ran).toEqual(['replica-1', 'replica-3']);
  });

  it('destroys the pooled connection if unlocking fails so no leaked session lock returns to the pool', async () => {
    const { db, heldBy, released } = fakeAdvisoryPool({ failUnlock: true });
    await expect(
      withPluginSyncLock(db, async () => {
        throw new Error('round failed');
      }),
    ).rejects.toThrow('round failed');

    expect(released).toEqual([{ id: 1, destroy: true }]);
    expect(heldBy.size).toBe(0);
  });

  it('acquires and releases the advisory lock cleanly on PGlite', async () => {
    const client = new PGlite();
    try {
      const db = drizzle(client, { schema: catalogSchema });
      let ran = 0;
      const acquired = await withPluginSyncLock(db, async () => {
        ran += 1;
      });
      expect(acquired).toBe(true);
      expect(ran).toBe(1);
    } finally {
      await client.close();
    }
  });
});
