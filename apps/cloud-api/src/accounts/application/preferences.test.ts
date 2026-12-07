import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '../domain/preferences.js';
import type { Preferences, Theme } from '../domain/preferences.js';
import type { SignedIn } from '../domain/person.js';
import type { PreferencesStore } from './ports.js';
import { readPreferences, setTheme } from './preferences.js';

/** A store in memory, keyed by person. */
function memoryStore(): PreferencesStore & { kept: Map<string, Theme> } {
  const kept = new Map<string, Theme>();
  return {
    kept,
    async of(userId): Promise<Preferences> {
      const theme = kept.get(userId);
      return theme === undefined ? DEFAULT_PREFERENCES : { theme };
    },
    async setTheme({ userId, theme }) {
      kept.set(userId, theme);
    },
  };
}

const dana: SignedIn = {
  sessionId: 's1',
  person: { id: 'dana', name: 'Dana Ortiz', email: 'dana@acme.test', image: null },
  activeWorkspaceId: null,
};

describe('a person’s preferences', () => {
  it('are the defaults until they choose, with no workspace open', async () => {
    expect(await readPreferences(memoryStore(), dana)).toEqual({ theme: 'system' });
  });

  it('keep the theme chosen, on the asker’s account alone', async () => {
    const store = memoryStore();
    expect(await setTheme(store, dana, { theme: 'dark' })).toEqual({
      kind: 'changed',
      preferences: { theme: 'dark' },
    });
    expect(await readPreferences(store, dana)).toEqual({ theme: 'dark' });
    expect([...store.kept]).toEqual([['dana', 'dark']]);
  });

  it('refuse a theme outside the three, and keep nothing', async () => {
    const store = memoryStore();
    for (const theme of ['sepia', '', undefined, 3]) {
      expect(await setTheme(store, dana, { theme })).toEqual({
        kind: 'invalid',
        problem: 'theme_unknown',
      });
    }
    expect(store.kept.size).toBe(0);
  });
});
