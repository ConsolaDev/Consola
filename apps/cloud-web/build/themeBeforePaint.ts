import type { Plugin } from 'vite';
import { THEME_KEY } from '../src/domain/theme';

/**
 * The scheme the page is drawn in, set on its root before it paints: the theme this browser last
 * kept of the person's (`THEME_KEY`, `services/themeStore.ts`), or the computer's scheme for
 * System, an unreadable copy or none, as `schemeOf` would say. The page's scripts load after the
 * first paint can happen, and `styles.css` draws light until the root says otherwise, so without
 * this a dark computer, or a light choice on one, would flash the wrong colours on every load.
 * The person's account still decides once it answers (`ui/AppTheme.tsx`).
 *
 * It is the page's one inline script, and reads nothing but storage and the colour scheme:
 * `index.html`'s policy (`contentSecurity.ts`) sets `img-src` alone, so it runs.
 */
export function themeBeforePaintScript(): string {
  return [
    '(function () {',
    '  var theme = null;',
    `  try { theme = window.localStorage.getItem(${JSON.stringify(THEME_KEY)}); } catch (e) {}`,
    "  var dark = theme === 'dark' || (theme !== 'light' && !!(window.matchMedia &&",
    "    window.matchMedia('(prefers-color-scheme: dark)').matches));",
    "  document.documentElement.dataset.theme = dark ? 'dark' : 'light';",
    '})();',
  ].join('\n');
}

/** Writes `themeBeforePaintScript` into `index.html`'s head, before anything else is read. */
export function themeBeforePaint(): Plugin {
  return {
    name: 'consola:theme-before-paint',
    transformIndexHtml: () => [
      { tag: 'script', children: themeBeforePaintScript(), injectTo: 'head-prepend' },
    ],
  };
}
