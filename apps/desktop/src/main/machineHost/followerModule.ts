import * as path from 'node:path';
import { FOLLOWER_BUNDLE } from './followerContract';
import type { ConversationFollowerModule } from './followerContract';

/**
 * Main's conversation follower, bundled beside main's compiled `machineHost/`
 * (`scripts/bundle-follower.mjs`), or null when the bundle is not there (a build that skipped
 * it): conversations then read as `exited` to attention, as before 42.38, and the reason is
 * logged once. `followerBundle.test.ts` builds the bundle and loads it through here, so a bundle
 * that does not load fails the desktop's unit tests, not only its E2E.
 */
export function loadFollowerModule(
  file: string = path.join(__dirname, FOLLOWER_BUNDLE),
  load: (file: string) => unknown = (bundle) =>
    // oxlint-disable-next-line typescript/no-require-imports -- the bundle is CommonJS built beside main's output, found by path at run time
    require(bundle),
): ConversationFollowerModule | null {
  try {
    const loaded = load(file) as Partial<ConversationFollowerModule> | null;
    if (typeof loaded?.followConversation === 'function') {
      return { followConversation: loaded.followConversation };
    }
    console.warn(`[conversations] ${file} exports no follower; conversations go unfollowed.`);
  } catch (error) {
    console.warn(
      `[conversations] No conversation follower at ${file}; conversations go unfollowed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return null;
}
