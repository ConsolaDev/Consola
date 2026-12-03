/**
 * The modifier that sends a message into the running turn: Command on a Mac, Control elsewhere.
 * Either counts anywhere, since this view never asks the page which machine it is on (its boundary
 * test refuses `navigator`).
 */
export const isNowModifier = (event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}): boolean => event.metaKey !== event.ctrlKey;

/** Which machine's keys a shortcut is written with; the app that knows says so (`keys`). */
export type ComposerKeys = 'mac' | 'other';

/** How the two shortcuts are written: as the machine's own, or as both where it is not known. */
export function sendNowKeys(keys: ComposerKeys | undefined): { now: string; first: string } {
  if (keys === 'mac') return { now: '⌘↵', first: '⌘⇧↵' };
  const modifier = keys === 'other' ? 'Ctrl' : '⌘/Ctrl';
  return { now: `${modifier}+Enter`, first: `${modifier}+Shift+Enter` };
}
