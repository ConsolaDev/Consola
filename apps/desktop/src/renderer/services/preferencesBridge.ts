import type { RuntimeMode } from '@consola/conversation';
import type { BrowserSearchEngine, LinkTarget } from '../../shared/browser';
import { DEFAULT_PREFERENCES } from '../../shared/preferences';
import type { Preferences } from '../../shared/preferences';
import type { WorktreeCleanupRules } from '../../shared/worktreeCleanup';
import type { SnoozePresetSetting } from '../../shared/snooze';

/**
 * Preferences Bridge - Isolates all window.preferencesAPI access to this single file.
 */

function getAPI() {
  if (typeof window !== 'undefined' && window.preferencesAPI) {
    return window.preferencesAPI;
  }
  return null;
}

export const preferencesBridge = {
  get: async (): Promise<Preferences> => (await getAPI()?.get()) ?? DEFAULT_PREFERENCES,

  /** Days idle before a session settles itself; 0 turns it off. */
  setAutoSettleDays: async (days: number): Promise<void> => {
    await getAPI()?.setAutoSettleDays(days);
  },

  /** The global worktree cleanup rules. */
  setWorktreeCleanup: async (rules: WorktreeCleanupRules): Promise<void> => {
    await getAPI()?.setWorktreeCleanup(rules);
  },

  /** Where a link clicked in a conversation or a terminal opens. */
  setLinkTarget: async (target: LinkTarget): Promise<void> => {
    await getAPI()?.setLinkTarget(target);
  },

  /** The person has read the one-time explanation, in whichever window. */
  acknowledgeAutoSettle: async (): Promise<void> => {
    await getAPI()?.acknowledgeAutoSettle();
  },

  /** The Snooze menu every window shows. */
  setSnoozePresets: async (presets: SnoozePresetSetting[]): Promise<void> => {
    await getAPI()?.setSnoozePresets(presets);
  },

  /** Whether a session that stops on a usage limit snoozes itself until the reset. */
  setSnoozeAtUsageLimit: async (on: boolean): Promise<void> => {
    await getAPI()?.setSnoozeAtUsageLimit(on);
  },

  /** The access mode the person last chose in a conversation's switcher: new ones open in it. */
  // It takes the wire's mode, so the modes main keeps (`ConversationRuntimeMode`) must hold each.
  setConversationRuntimeMode: async (mode: RuntimeMode): Promise<void> => {
    await getAPI()?.setConversationRuntimeMode(mode);
  },

  /** Whether agents may use the browser in every workspace that follows the app. */
  setAgentBrowserAccess: async (on: boolean): Promise<void> => {
    await getAPI()?.setAgentBrowserAccess(on);
  },

  /** What the address bar searches with when the text is not an address. */
  setBrowserSearchEngine: async (engine: BrowserSearchEngine): Promise<void> => {
    await getAPI()?.setBrowserSearchEngine(engine);
  },

  /** The Custom engine's search URL, `%s` where the terms go. */
  setBrowserCustomSearchUrl: async (url: string): Promise<void> => {
    await getAPI()?.setBrowserCustomSearchUrl(url);
  },

  /** Hear a change from any window. Returns the unsubscribe. */
  onChanged: (callback: (preferences: Preferences) => void): (() => void) =>
    getAPI()?.onChanged(callback) ?? (() => {}),
};
