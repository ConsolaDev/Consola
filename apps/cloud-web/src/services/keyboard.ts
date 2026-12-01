import { isPanelShortcut } from '../domain/shell';

/*
 * How this browser's platform writes a shortcut's modifier, beside what it picks: `⌘` on Apple's,
 * `Ctrl+` on every other. The model picker takes either key, so this is only how it is said. And
 * the page's own shortcuts, heard on the whole window.
 */

/** `⌘` on a Mac, an iPad or an iPhone, else `Ctrl+`; `platform` is the browser's by default. */
export function shortcutModifier(
  platform: string = globalThis.navigator?.platform ?? '',
): '⌘' | 'Ctrl+' {
  return /Mac|iPhone|iPad|iPod/i.test(platform) ? '⌘' : 'Ctrl+';
}

/** The panel's shortcut as this platform writes it: `⌘\` or `Ctrl+\`. */
export function panelShortcutWords(platform?: string): string {
  return `${shortcutModifier(platform)}\\`;
}

/** The panel's shortcut for `aria-keyshortcuts`: `Meta+\` on Apple's platforms, else `Control+\`. */
export function panelShortcutAria(platform?: string): string {
  return shortcutModifier(platform) === '⌘' ? 'Meta+\\' : 'Control+\\';
}

/**
 * Hears ⌘\ or Ctrl+\ anywhere on the page (`isPanelShortcut`), unless something on it already
 * took the key, and keeps the browser from acting on it too. A page under a modal dialog
 * (Settings) is out of reach, so the shortcut waits until it closes. Returns what stops it.
 */
export function onPanelShortcut(listener: () => void): () => void {
  const heard = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !isPanelShortcut(event)) return;
    if (document.querySelector('dialog:modal')) return;
    event.preventDefault();
    listener();
  };
  window.addEventListener('keydown', heard);
  return () => window.removeEventListener('keydown', heard);
}

/**
 * Hears Escape anywhere on the page, unless something on it already took the key (an open menu,
 * a dialog). Returns what stops it.
 */
export function onEscape(listener: () => void): () => void {
  const heard = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.key !== 'Escape') return;
    listener();
  };
  window.addEventListener('keydown', heard);
  return () => window.removeEventListener('keydown', heard);
}
