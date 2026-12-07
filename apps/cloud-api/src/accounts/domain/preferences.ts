/**
 * The themes a person can choose for Consola's pages: the one their computer asks for, or light or
 * dark whatever it asks. The ids are the desktop app's own (`ThemeMode` in its settings store), so
 * a choice reads the same in both. An id never changes once an account may hold it.
 */
export const THEMES = ['system', 'light', 'dark'] as const;

export type Theme = (typeof THEMES)[number];

/** What an account that never chose wears: whatever the computer asks for. */
export const DEFAULT_THEME: Theme = 'system';

/** A person's own settings, the same in every workspace and every browser they sign in on. */
export type Preferences = { theme: Theme };

/** The settings of someone who has chosen nothing yet. */
export const DEFAULT_PREFERENCES: Preferences = { theme: DEFAULT_THEME };

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

/** Whether `value` is a theme a person may choose; anything else is `theme_unknown`. */
export function checkTheme(
  value: unknown,
): { ok: true; theme: Theme } | { ok: false; problem: 'theme_unknown' } {
  return isTheme(value) ? { ok: true, theme: value } : { ok: false, problem: 'theme_unknown' };
}
