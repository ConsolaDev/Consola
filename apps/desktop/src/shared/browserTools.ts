/**
 * The browser menu's pure rules: zoom steps, the find bar's count, and which
 * visited pages the address bar suggests. No IO, no DOM, no Electron, so main,
 * the renderer and tests all read it.
 */

import type { BrowserHistoryEntry } from './browser';

// --- Zoom ---

export type ZoomStep = 'in' | 'out' | 'reset';

/**
 * The zoom factors a tab steps through, as t3code's browser has them (1 is
 * 100%). Each tab keeps its own (`BrowserTab.zoom`), starts at the person's
 * default (`Preferences.browserDefaultZoom`) and is only ever on one of these.
 */
export const BROWSER_ZOOM_LEVELS: readonly number[] = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];

/** 100%: a tab nothing set the zoom of. */
export const DEFAULT_BROWSER_ZOOM = 1;

/** Factors this close are one level: Chromium hands back a factor computed from a level. */
const ZOOM_EPSILON = 0.001;

const sameZoom = (a: number, b: number) => Math.abs(a - b) < ZOOM_EPSILON;

/** Whether a value is one of the levels, as a setting must be. */
export function isBrowserZoom(value: unknown): value is number {
  return typeof value === 'number' && BROWSER_ZOOM_LEVELS.some((level) => sameZoom(level, value));
}

/** The level nearest a stored factor; 100% for anything that is not a positive number. */
export function normalizeZoom(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_BROWSER_ZOOM;
  }
  let nearest = BROWSER_ZOOM_LEVELS[0];
  for (const level of BROWSER_ZOOM_LEVELS) {
    if (Math.abs(level - value) < Math.abs(nearest - value)) nearest = level;
  }
  return nearest;
}

/**
 * The factor a step leads to: the next level in or out, stopping at the
 * ends, and 100% for `reset`. From a factor between two levels, in is the
 * one above it and out the one below.
 */
export function stepZoom(factor: number, step: ZoomStep): number {
  if (step === 'reset') return DEFAULT_BROWSER_ZOOM;
  const from = Number.isFinite(factor) && factor > 0 ? factor : DEFAULT_BROWSER_ZOOM;
  const last = BROWSER_ZOOM_LEVELS.length - 1;
  // The level the factor is on, or else the first one above it.
  const at = BROWSER_ZOOM_LEVELS.findIndex((level) => sameZoom(level, from) || level > from);
  // Past the last level, the last is both the one below and as far in as it goes.
  if (at < 0) return BROWSER_ZOOM_LEVELS[last];
  const onLevel = sameZoom(BROWSER_ZOOM_LEVELS[at], from);
  const index = step === 'in' ? (onLevel ? at + 1 : at) : at - 1;
  return BROWSER_ZOOM_LEVELS[Math.min(last, Math.max(0, index))];
}

/** What a factor means to the person: 1.25 is 125%. */
export function zoomPercent(factor: number): number {
  return Math.round(factor * 100);
}

// --- Find on page ---

/** What `found-in-page` last said for the current search. */
export interface FindResult {
  /** The match shown, counting from 1; 0 when there is none. */
  active: number;
  total: number;
}

/** The find bar's "n of m". Nothing until the page has answered. */
export function findResultText(query: string, result: FindResult | null): string {
  if (!query || !result) return '';
  return result.total === 0 ? 'No matches' : `${result.active} of ${result.total}`;
}

// --- Address suggestions ---

export const MAX_SUGGESTIONS = 8;

/**
 * Visited pages whose address or title contains what was typed, newest first.
 * `exclude` is the address already showing, which suggesting back would only
 * repeat.
 */
export function suggestFromHistory(
  history: readonly BrowserHistoryEntry[],
  query: string,
  options: { exclude?: string } = {},
): BrowserHistoryEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return history
    .filter(
      (entry) =>
        entry.url !== options.exclude &&
        (entry.url.toLowerCase().includes(needle) || entry.title.toLowerCase().includes(needle)),
    )
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_SUGGESTIONS);
}
