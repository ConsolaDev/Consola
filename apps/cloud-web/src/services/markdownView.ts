/*
 * Which view the definition's editor opens Markdown files in, in this browser's storage. Only a
 * convenience: storage that is missing or refused (a private window, blocked site data) reads as
 * rendered and keeps nothing, so the next visit opens rendered again, and nothing else changes.
 */

import type { MarkdownView } from '../domain/markdownView';

const KEY = 'consola-cloud.markdown-view';

/** The view this browser last chose: rendered unless it chose source. */
export function readMarkdownView(): MarkdownView {
  try {
    return window.localStorage.getItem(KEY) === 'source' ? 'source' : 'rendered';
  } catch {
    return 'rendered';
  }
}

/** Keeps the view chosen in this browser, when storage takes it. */
export function writeMarkdownView(view: MarkdownView): void {
  try {
    window.localStorage.setItem(KEY, view);
  } catch {
    // Only a convenience: the next visit opens rendered.
  }
}
