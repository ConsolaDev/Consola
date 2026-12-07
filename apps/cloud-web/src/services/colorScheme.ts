import type { Scheme } from '../domain/theme';

/*
 * The computer's colour scheme, and the one the page is drawn in. `styles.css` keeps the page's
 * colours under `data-theme` on the root, `light` or `dark`, which `build/themeBeforePaint.ts`
 * sets before the page paints and `showScheme` keeps in step after.
 */

const DARK = '(prefers-color-scheme: dark)';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Whether the computer asks for dark now; false where the browser cannot say. */
export function systemPrefersDark(): boolean {
  return globalThis.matchMedia?.(DARK).matches ?? false;
}

/** Hears the computer move between light and dark. Returns what stops it. */
export function onSystemSchemeChange(listener: (dark: boolean) => void): () => void {
  const query = globalThis.matchMedia?.(DARK);
  if (!query) return () => {};
  const heard = (event: MediaQueryListEvent) => listener(event.matches);
  query.addEventListener('change', heard);
  return () => query.removeEventListener('change', heard);
}

/** Whether the person asked their computer for less motion. */
export function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.(REDUCED_MOTION).matches ?? false;
}

/** Draws the page in `scheme`, from its root. */
export function showScheme(scheme: Scheme): void {
  const root = globalThis.document?.documentElement;
  if (root && root.dataset.theme !== scheme) root.dataset.theme = scheme;
}
