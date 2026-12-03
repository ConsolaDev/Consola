/**
 * The modifier that sends a message into the running turn: Command on a Mac, Control elsewhere.
 * Either counts anywhere, since this view never asks the page which machine it is on (its boundary
 * test refuses `navigator`).
 */
export const isNowModifier = (event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}): boolean => event.metaKey !== event.ctrlKey;

/** How the two shortcuts are written. */
export const SEND_NOW_KEYS = '⌘/Ctrl+Enter';
export const SEND_FIRST_KEYS = '⌘/Ctrl+Shift+Enter';
