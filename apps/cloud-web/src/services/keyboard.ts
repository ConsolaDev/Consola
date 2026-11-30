/*
 * How this browser's platform writes a shortcut's modifier, beside what it picks: `⌘` on Apple's,
 * `Ctrl+` on every other. The model picker takes either key, so this is only how it is said.
 */

/** `⌘` on a Mac, an iPad or an iPhone, else `Ctrl+`; `platform` is the browser's by default. */
export function shortcutModifier(
  platform: string = globalThis.navigator?.platform ?? '',
): '⌘' | 'Ctrl+' {
  return /Mac|iPhone|iPad|iPod/i.test(platform) ? '⌘' : 'Ctrl+';
}
