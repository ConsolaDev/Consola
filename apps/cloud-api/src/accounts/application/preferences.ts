import { checkTheme } from '../domain/preferences.js';
import type { Preferences } from '../domain/preferences.js';
import type { SignedIn } from '../domain/person.js';
import type { PreferencesStore } from './ports.js';

/**
 * The asker's own settings. They are the person's, not a workspace's, so a session with no
 * workspace open has them too.
 */
export async function readPreferences(
  preferences: PreferencesStore,
  session: SignedIn,
): Promise<Preferences> {
  return preferences.of(session.person.id);
}

/**
 * Keeps the theme the asker chose, and answers their settings as they now stand. Only the asker's
 * own account changes: nothing in the request names whose it is.
 */
export async function setTheme(
  preferences: PreferencesStore,
  session: SignedIn,
  request: { theme?: unknown },
): Promise<
  { kind: 'changed'; preferences: Preferences } | { kind: 'invalid'; problem: 'theme_unknown' }
> {
  const checked = checkTheme(request.theme);
  if (!checked.ok) return { kind: 'invalid', problem: checked.problem };
  await preferences.setTheme({ userId: session.person.id, theme: checked.theme });
  return { kind: 'changed', preferences: await preferences.of(session.person.id) };
}
