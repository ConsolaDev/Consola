import { describe, expect, it } from 'vitest';
import { openTestDatabase } from './database.test-helpers.js';
import { teams } from './tables.js';
import { openWorkspace } from './teams.js';

describe('openTestDatabase', () => {
  it('opens databases of their own, each with company tables and no rows', async () => {
    const first = await openTestDatabase();
    const second = await openTestDatabase();
    try {
      await first.db.transaction((tx) =>
        openWorkspace(tx, { workspaceId: 'sprocket', ownerId: 'person-1' }),
      );
      expect(await first.db.select().from(teams)).toHaveLength(1);
      expect(await second.db.select().from(teams)).toEqual([]);
    } finally {
      await first.close();
      await second.close();
    }
    const third = await openTestDatabase();
    try {
      expect(await third.db.select().from(teams)).toEqual([]);
    } finally {
      await third.close();
    }
  });
});
