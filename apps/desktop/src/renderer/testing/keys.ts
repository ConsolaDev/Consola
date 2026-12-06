/**
 * A key held down, which Vitest's `userEvent` cannot do: it releases a key
 * before it presses it again. Pressed while held, a key comes again as the
 * browser's auto-repeat does (`event.repeat`). The commands are Playwright's
 * keyboard, run by the config (`vitest.config.ts`).
 */
import { commands } from 'vitest/browser';

declare module 'vitest/browser' {
  interface BrowserCommands {
    keyDown: (key: string) => Promise<void>;
    keyUp: (key: string) => Promise<void>;
  }
}

/** Presses `key` and holds it; called again while held, the key repeats. */
export function holdKey(key: string): Promise<void> {
  return commands.keyDown(key);
}

/** Lets go of a key `holdKey` holds. */
export function releaseKey(key: string): Promise<void> {
  return commands.keyUp(key);
}
