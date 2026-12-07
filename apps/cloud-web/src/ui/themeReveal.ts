import { flushSync } from 'react-dom';
import { prefersReducedMotion } from '../services/colorScheme';

/** Where on the window a reveal starts: the point the person pressed, or the choice they moved to. */
export type RevealOrigin = { readonly x: number; readonly y: number };

/** How long the new scheme takes to reach the window's far corner. */
const REVEAL_MS = 520;

/** The app's expo ease-out (`--ease-out-expo`): most of the way at once, then settling. */
const REVEAL_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

/**
 * Makes `change`, which moves the page to another scheme, as a circle of the new scheme spreading
 * from `from` across the old one: the answer to the person's press, played once. It is the
 * browser's own view transition (`styles.css` turns its crossfade off, under `data-theme-reveal`
 * alone, so no other transition is touched), and where there is none, the person asked for less
 * motion, or there is no point to start from, `change` is made at once. The page is never held up
 * by it: the browser draws the new scheme underneath from the start.
 */
export function revealScheme(change: () => void, from: RevealOrigin | null): void {
  if (
    from === null ||
    typeof document.startViewTransition !== 'function' ||
    prefersReducedMotion()
  ) {
    change();
    return;
  }
  const root = document.documentElement;
  root.dataset.themeReveal = '';
  let transition: ViewTransition;
  try {
    // The new scheme has to be in the page when the callback returns, so React draws it now.
    transition = document.startViewTransition(() => flushSync(change));
  } catch {
    delete root.dataset.themeReveal;
    change();
    return;
  }
  void transition.ready.then(
    () => {
      const reach = Math.hypot(
        Math.max(from.x, window.innerWidth - from.x),
        Math.max(from.y, window.innerHeight - from.y),
      );
      const at = `at ${from.x}px ${from.y}px`;
      root.animate(
        { clipPath: [`circle(0px ${at})`, `circle(${reach}px ${at})`] },
        { duration: REVEAL_MS, easing: REVEAL_EASE, pseudoElement: '::view-transition-new(root)' },
      );
    },
    // A transition the browser skipped (the tab hidden, another one started) still made the change.
    () => {},
  );
  void transition.finished.finally(() => {
    delete root.dataset.themeReveal;
  });
}
