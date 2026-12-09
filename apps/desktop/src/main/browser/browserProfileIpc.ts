import { browserProfileIds, browserProfilePartition } from '../../shared/browserProfiles';
import type { BrowserProfile } from '../../shared/browserProfiles';
import { IPC_CHANNELS } from '../../shared/constants';
import type { guardedIpc } from '../guardedIpc';
import type { PreferencesService } from '../state/PreferencesService';
import type { BrowserService } from './BrowserService';

export interface BrowserProfileIpcDeps {
  ipc: Pick<typeof guardedIpc, 'handle' | 'removeHandler'>;
  preferences: Pick<
    PreferencesService,
    | 'get'
    | 'addBrowserProfile'
    | 'renameBrowserProfile'
    | 'setBrowserDefaultProfile'
    | 'removeBrowserProfile'
  >;
  browser: Pick<BrowserService, 'closeProfileTabs'>;
  /** Every workspace there is now: each has a partition of its own per profile. */
  workspaceIds(): readonly string[];
  /** Empties one partition: cookies, storage, caches and sign-ins. Rejects when it could not. */
  clearPartition(partition: string): Promise<void>;
}

const CHANNELS = [
  IPC_CHANNELS.PREFERENCES_ADD_BROWSER_PROFILE,
  IPC_CHANNELS.PREFERENCES_RENAME_BROWSER_PROFILE,
  IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_PROFILE,
  IPC_CHANNELS.PREFERENCES_CLEAR_BROWSER_PROFILE_DATA,
  IPC_CHANNELS.PREFERENCES_REMOVE_BROWSER_PROFILE,
];

/**
 * Settings › Browser's profiles. The profile list is one for the app and lives
 * in the preferences, which every window is pushed; its data lives in one
 * partition per profile in each workspace (`browserProfilePartition`), so a
 * profile's data is cleared, or removed, in every workspace at once.
 *
 * Main makes every id and name: the window names only a profile that exists,
 * and anything else is ignored.
 */
export function registerBrowserProfileHandlers(deps: BrowserProfileIpcDeps): { remove(): void } {
  const { ipc, preferences } = deps;

  /** Empties a profile's partition in every workspace, each on its own; rejects if any failed. */
  const clearEverywhere = async (profileId: string): Promise<void> => {
    const results = await Promise.allSettled(
      deps
        .workspaceIds()
        .map((workspaceId) => deps.clearPartition(browserProfilePartition(workspaceId, profileId))),
    );
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) {
      console.error(`Could not clear the data of browser profile ${profileId}:`, failed.reason);
      throw new Error('The profile’s data could not be cleared.');
    }
  };

  ipc.handle(IPC_CHANNELS.PREFERENCES_ADD_BROWSER_PROFILE, (): BrowserProfile | null =>
    preferences.addBrowserProfile(),
  );
  ipc.handle(
    IPC_CHANNELS.PREFERENCES_RENAME_BROWSER_PROFILE,
    (_event, id: unknown, name: unknown) => preferences.renameBrowserProfile(id, name),
  );
  ipc.handle(IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_PROFILE, (_event, id: unknown) =>
    preferences.setBrowserDefaultProfile(id),
  );

  // "Clear cookies and cache": any profile, the built-in two included. Its
  // pages stay open, as with the workspace's own "Clear browsing data".
  ipc.handle(IPC_CHANNELS.PREFERENCES_CLEAR_BROWSER_PROFILE_DATA, async (_event, id: unknown) => {
    if (typeof id !== 'string' || !browserProfileIds(preferences.get()).includes(id)) return;
    await clearEverywhere(id);
  });

  // "Remove profile and data": one of the person's own. Its tabs close first,
  // since a live page would write its partition again once it was cleared;
  // the profile is forgotten only once its data is gone, so a failed clear can
  // be tried again. A tab opened in it meanwhile, in another window, goes too.
  ipc.handle(IPC_CHANNELS.PREFERENCES_REMOVE_BROWSER_PROFILE, async (_event, id: unknown) => {
    const profile = preferences.get().browserProfiles.find((candidate) => candidate.id === id);
    if (!profile) return;
    const profileId = profile.id;
    deps.browser.closeProfileTabs((candidate) => candidate === profileId);
    await clearEverywhere(profileId);
    preferences.removeBrowserProfile(profileId);
    deps.browser.closeProfileTabs((candidate) => candidate === profileId);
  });

  return { remove: () => CHANNELS.forEach((channel) => ipc.removeHandler(channel)) };
}
