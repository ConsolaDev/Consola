import type { WebContents } from 'electron';
import type { ZoomStep } from '../shared/browserTools';

/**
 * View › Zoom In, Zoom Out and Actual Size.
 *
 * Electron's own menu roles zoom whatever web contents has the keyboard, and
 * Chromium keyed the zoom by the page's site, so every Consola window, which
 * all show one page, zoomed together and kept the level across launches. Each
 * window now keeps a zoom of its own document instead (the preload holds it:
 * a browser tab can keep its own zoom only while the window that shows it
 * does), which Chromium neither shares nor keeps. So the menu does both here:
 * it steps every Consola window to one level and keeps that level
 * (`Preferences.appZoomLevel`), which each window starts at.
 *
 * A window's zoom reaches every page it shows, so each tab's own zoom is put
 * back after it. A page with the keyboard is its tab's: its tab's zoom steps,
 * as the browser's ⌘+ does. Anything else (a page's popup, a DevTools window)
 * steps alone, as Electron's roles did.
 */

/** Half a level is about 10%, Electron's own step. */
export const APP_ZOOM_STEP = 0.5;

export interface AppZoomDeps {
  /** Every Consola window's web contents. */
  windows(): WebContents[];
  /** The web contents that has the keyboard, if any (`webContents.getFocusedWebContents`). */
  focused(): WebContents | null;
  /** Steps the zoom of the tab a page is bound to; false when it is no tab's page. */
  stepTab(guestId: number, step: ZoomStep): boolean;
  /** Keeps the windows' level for the next window and the next launch. */
  keep(level: number): void;
  /** Puts every tab's own zoom back on its page. */
  reapplyTabs(): void;
}

/** The level a step leads to from `level`, 0 being 100%. */
export function stepAppZoom(level: number, step: ZoomStep): number {
  if (step === 'reset') return 0;
  const from = Number.isFinite(level) ? level : 0;
  return from + (step === 'in' ? APP_ZOOM_STEP : -APP_ZOOM_STEP);
}

export function zoomFromMenu(step: ZoomStep, deps: AppZoomDeps): void {
  const focused = deps.focused();
  const windows = deps.windows().filter((contents) => !contents.isDestroyed());
  if (focused && !focused.isDestroyed() && !windows.includes(focused)) {
    if (focused.getType() === 'webview' && deps.stepTab(focused.id, step)) return;
    focused.setZoomLevel(stepAppZoom(focused.getZoomLevel(), step));
    return;
  }
  const [first] = windows;
  if (!first) return;
  const to = stepAppZoom((focused ?? first).getZoomLevel(), step);
  for (const contents of windows) contents.setZoomLevel(to);
  // As Chromium holds it: it keeps a level within the zoom it can show.
  deps.keep(first.getZoomLevel());
  deps.reapplyTabs();
}

let readKept: () => number | null = () => null;

/** Where the kept level is read from; main wires it to its preferences as it starts. */
export function readAppZoomFrom(read: () => number | null): void {
  readKept = read;
}

/** The level View › Zoom In last left the windows at, or null when it never did. */
export function keptAppZoom(): number | null {
  return readKept();
}
