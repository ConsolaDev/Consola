/*
 * Whether the window is narrow: as wide as a phone or a split screen, where the panel beside the
 * rail would take the page's room, so it opens over the page instead (`styles.css` draws the
 * same width).
 */

const NARROW = '(max-width: 760px)';

/** Whether the window is narrow now; false where the browser cannot say. */
export function isNarrowWindow(): boolean {
  return globalThis.matchMedia?.(NARROW).matches ?? false;
}

/** Hears the window become narrow or wide. Returns what stops it. */
export function onNarrowWindowChange(listener: () => void): () => void {
  const query = globalThis.matchMedia?.(NARROW);
  if (!query) return () => {};
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
