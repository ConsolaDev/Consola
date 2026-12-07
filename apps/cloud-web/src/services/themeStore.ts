import { readThemeText, THEME_KEY } from '../domain/theme';
import type { Theme } from '../domain/theme';

/*
 * This browser's copy of the person's theme (`THEME_KEY`), so the page paints in it before their
 * account answers. Only a convenience: storage that is missing, full or refused (a private
 * window, blocked site data) reads as nothing kept and keeps nothing, and the account still
 * decides once it answers.
 */

/** The theme this browser last kept, or null when it holds nothing readable. */
export function readThemeCopy(): Theme | null {
  try {
    return readThemeText(window.localStorage.getItem(THEME_KEY));
  } catch {
    return null;
  }
}

/** Keeps `theme` as this browser's copy, when storage takes it. */
export function writeThemeCopy(theme: Theme): void {
  try {
    if (window.localStorage.getItem(THEME_KEY) !== theme) {
      window.localStorage.setItem(THEME_KEY, theme);
    }
  } catch {
    // Only a convenience: the account still holds the theme.
  }
}

/**
 * Hears another tab of this browser change its copy, with the theme it now holds. A tab never
 * hears its own writes. Returns what stops it.
 */
export function onThemeCopyChange(listener: (theme: Theme) => void): () => void {
  const target = globalThis.window;
  if (!target?.addEventListener) return () => {};
  const heard = (event: StorageEvent) => {
    if (event.key !== THEME_KEY) return;
    const theme = readThemeText(event.newValue);
    if (theme !== null) listener(theme);
  };
  target.addEventListener('storage', heard);
  return () => target.removeEventListener('storage', heard);
}
