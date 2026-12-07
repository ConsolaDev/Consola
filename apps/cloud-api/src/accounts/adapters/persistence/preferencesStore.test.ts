import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PreferencesStore } from '../../application/ports.js';
import { openTestDatabase } from './database.test-helpers.js';
import type { Database } from './database.js';
import { createPreferencesStore } from './preferencesStore.js';
import { schema } from './schema.js';

let db: Database;
let close: () => Promise<void>;
let preferences: PreferencesStore;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  await db.insert(schema.user).values([
    { id: 'dana', name: 'Dana', email: 'dana@acme.test', emailVerified: true },
    { id: 'lee', name: 'Lee', email: 'lee@sprocket.test', emailVerified: true },
  ]);
  preferences = createPreferencesStore(db);
});

afterEach(async () => {
  await close();
});

const rows = () =>
  db
    .select({ userId: schema.personPreferences.userId, theme: schema.personPreferences.theme })
    .from(schema.personPreferences);

describe('the preferences store', () => {
  it('reads the defaults for someone who chose nothing, and writes no row for it', async () => {
    expect(await preferences.of('dana')).toEqual({ theme: 'system' });
    expect(await rows()).toEqual([]);
  });

  it('keeps one theme per person, the last chosen, and nobody else’s', async () => {
    await preferences.setTheme({ userId: 'dana', theme: 'light' });
    await preferences.setTheme({ userId: 'dana', theme: 'dark' });
    await preferences.setTheme({ userId: 'lee', theme: 'light' });
    expect(await preferences.of('dana')).toEqual({ theme: 'dark' });
    expect(await preferences.of('lee')).toEqual({ theme: 'light' });
    expect(await rows()).toEqual([
      { userId: 'dana', theme: 'dark' },
      { userId: 'lee', theme: 'light' },
    ]);
  });

  it('reads a theme it does not know as the default', async () => {
    await db
      .insert(schema.personPreferences)
      .values({ userId: 'dana', theme: 'sepia', updatedAt: new Date() });
    expect(await preferences.of('dana')).toEqual({ theme: 'system' });
  });

  it('lets the row go with its account', async () => {
    await preferences.setTheme({ userId: 'dana', theme: 'dark' });
    await db.delete(schema.user).where(eq(schema.user.id, 'dana'));
    expect(await rows()).toEqual([]);
  });
});
