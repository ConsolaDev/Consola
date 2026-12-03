/**
 * A press that moves the keyboard, held down: the key goes on repeating where the keyboard went,
 * and would press that too. Opening a subagent puts it on the way back, and going back on the row.
 */
import type { KeyboardEvent } from 'react';

/** A button's `onKeyDown`: a key that repeats presses nothing. */
export function onlyOwnPress(event: KeyboardEvent): void {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
}
