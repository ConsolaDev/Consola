import { describe, expect, it } from 'vitest';
import { browserPartitionFor } from './browser';
import {
  BROWSER_PROFILE_MAX_COUNT,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  browserProfilePartition,
  DEFAULT_BROWSER_PROFILE_ID,
  defaultBrowserProfileId,
  INCOGNITO_BROWSER_PROFILE_ID,
  isWorkspaceProfilePartition,
  nextProfileName,
  normalizeBrowserProfileSettings,
  normalizeBrowserProfiles,
  profileBadge,
  profileName,
  tabProfileId,
  withDefaultProfile,
  withNewProfile,
  withProfileRemoved,
  withProfileRenamed,
} from './browserProfiles';
import type { BrowserProfile, BrowserProfileSettings } from './browserProfiles';

const WS = '6f1c2a3b-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
const OTHER_WS = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';

const profile = (id: string, name: string): BrowserProfile => ({ id, name, kind: 'persistent' });
const none: BrowserProfileSettings = {
  browserProfiles: [],
  browserDefaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
};
const withWork: BrowserProfileSettings = {
  browserProfiles: [profile('work-1', 'Work')],
  browserDefaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
};

describe('naming', () => {
  it('calls a new profile "New profile", then numbers it past the names taken', () => {
    expect(nextProfileName([])).toBe('New profile');
    expect(nextProfileName([profile('a', 'New profile')])).toBe('New profile 2');
    expect(nextProfileName([profile('a', 'New profile'), profile('b', 'New profile 2')])).toBe(
      'New profile 3',
    );
    // The built-in names are taken too.
    expect(nextProfileName([], 'Default')).toBe('Default 2');
  });

  it('keeps a name trimmed and at most 48 characters, and none that is empty', () => {
    expect(profileName('  Work  ')).toBe('Work');
    expect(profileName('x'.repeat(60))).toHaveLength(BROWSER_PROFILE_NAME_MAX_LENGTH);
    expect(profileName('   ')).toBeNull();
    expect(profileName(3)).toBeNull();
  });
});

describe('changing the profiles', () => {
  it('adds a blank profile with the id main made, up to 24', () => {
    const added = withNewProfile(none, 'p-1');
    expect(added?.profile).toEqual({ id: 'p-1', name: 'New profile', kind: 'persistent' });
    expect(added?.settings.browserProfiles).toEqual([added?.profile]);

    const full: BrowserProfileSettings = {
      ...none,
      browserProfiles: Array.from({ length: BROWSER_PROFILE_MAX_COUNT }, (_, index) =>
        profile(`p-${index}`, `P ${index}`),
      ),
    };
    expect(withNewProfile(full, 'p-more')).toBeNull();
  });

  it('refuses an id that is a built-in one, already taken, or unfit for a partition', () => {
    expect(withNewProfile(none, DEFAULT_BROWSER_PROFILE_ID)).toBeNull();
    expect(withNewProfile(none, INCOGNITO_BROWSER_PROFILE_ID)).toBeNull();
    expect(withNewProfile(withWork, 'work-1')).toBeNull();
    expect(withNewProfile(none, 'a/b')).toBeNull();
    expect(withNewProfile(none, '')).toBeNull();
  });

  it('renames only one of the person’s profiles, and never to nothing', () => {
    expect(withProfileRenamed(withWork, 'work-1', ' Clients ').browserProfiles[0].name).toBe(
      'Clients',
    );
    expect(withProfileRenamed(withWork, 'work-1', '  ')).toBe(withWork);
    expect(withProfileRenamed(withWork, DEFAULT_BROWSER_PROFILE_ID, 'Mine')).toBe(withWork);
  });

  it('makes Default or one of the person’s profiles the default, never Incognito', () => {
    expect(withDefaultProfile(withWork, 'work-1').browserDefaultProfileId).toBe('work-1');
    expect(withDefaultProfile(withWork, INCOGNITO_BROWSER_PROFILE_ID)).toBe(withWork);
    expect(withDefaultProfile(withWork, 'gone')).toBe(withWork);
    const onWork = withDefaultProfile(withWork, 'work-1');
    expect(withDefaultProfile(onWork, DEFAULT_BROWSER_PROFILE_ID).browserDefaultProfileId).toBe(
      DEFAULT_BROWSER_PROFILE_ID,
    );
  });

  it('removes a profile, and new tabs open in Default again if it was the default', () => {
    const onWork = withDefaultProfile(withWork, 'work-1');
    expect(withProfileRemoved(onWork, 'work-1')).toEqual(none);
    expect(withProfileRemoved(withWork, DEFAULT_BROWSER_PROFILE_ID)).toBe(withWork);
  });

  it('opens new tabs in Default when the default named is gone', () => {
    expect(defaultBrowserProfileId({ ...none, browserDefaultProfileId: 'gone' })).toBe(
      DEFAULT_BROWSER_PROFILE_ID,
    );
    expect(defaultBrowserProfileId({ ...withWork, browserDefaultProfileId: 'work-1' })).toBe(
      'work-1',
    );
  });
});

describe('reading stored profiles', () => {
  it('reads a file from before profiles as none, with Default the default', () => {
    expect(normalizeBrowserProfileSettings({})).toEqual(none);
  });

  it('keeps each valid profile once, at most 24, and drops the rest one by one', () => {
    const stored = [
      { id: 'a', name: 'A', kind: 'persistent' },
      { id: 'a', name: 'Twice', kind: 'persistent' },
      { id: DEFAULT_BROWSER_PROFILE_ID, name: 'Mine', kind: 'persistent' },
      { id: INCOGNITO_BROWSER_PROFILE_ID, name: 'Private', kind: 'incognito' },
      { id: 'b c', name: 'Spaced', kind: 'persistent' },
      { id: 'c', name: '   ', kind: 'persistent' },
      // Only the built-in Incognito profile is held in memory.
      { id: 'd', name: 'D', kind: 'incognito' },
      'nonsense',
    ];
    expect(normalizeBrowserProfiles(stored)).toEqual([profile('a', 'A'), profile('d', 'D')]);
    const many = Array.from({ length: 30 }, (_, index) => profile(`p${index}`, `P${index}`));
    expect(normalizeBrowserProfiles(many)).toHaveLength(BROWSER_PROFILE_MAX_COUNT);
  });

  it('keeps a stored default only while it is one of the profiles', () => {
    const browserProfiles = [profile('a', 'A')];
    expect(
      normalizeBrowserProfileSettings({ browserProfiles, browserDefaultProfileId: 'a' })
        .browserDefaultProfileId,
    ).toBe('a');
    for (const stored of ['gone', INCOGNITO_BROWSER_PROFILE_ID, 4]) {
      expect(
        normalizeBrowserProfileSettings({ browserProfiles, browserDefaultProfileId: stored })
          .browserDefaultProfileId,
      ).toBe(DEFAULT_BROWSER_PROFILE_ID);
    }
  });
});

describe('partitions', () => {
  it("keeps Default in the workspace's partition from before profiles", () => {
    expect(browserProfilePartition(WS, DEFAULT_BROWSER_PROFILE_ID)).toBe(browserPartitionFor(WS));
  });

  it('gives each profile a partition of its own in each workspace, Incognito one in memory', () => {
    expect(browserProfilePartition(WS, 'work-1')).toBe(`persist:consola-browser-${WS}-p-work-1`);
    expect(browserProfilePartition(WS, INCOGNITO_BROWSER_PROFILE_ID)).toBe(
      `consola-browser-${WS}-incognito`,
    );
    expect(browserProfilePartition(OTHER_WS, 'work-1')).not.toBe(
      browserProfilePartition(WS, 'work-1'),
    );
  });

  it("knows a workspace's partitions of the profiles that exist, and no other", () => {
    const ids = [DEFAULT_BROWSER_PROFILE_ID, INCOGNITO_BROWSER_PROFILE_ID, 'work-1'];
    for (const profileId of ids) {
      expect(isWorkspaceProfilePartition(browserProfilePartition(WS, profileId), WS, ids)).toBe(
        true,
      );
    }
    expect(isWorkspaceProfilePartition(browserProfilePartition(OTHER_WS, 'work-1'), WS, ids)).toBe(
      false,
    );
    expect(isWorkspaceProfilePartition(browserProfilePartition(WS, 'gone'), WS, ids)).toBe(false);
    expect(isWorkspaceProfilePartition(undefined, WS, ids)).toBe(false);
  });

  it('reads a tab that names no profile as Default', () => {
    expect(tabProfileId({})).toBe(DEFAULT_BROWSER_PROFILE_ID);
    expect(tabProfileId({ profileId: 'work-1' })).toBe('work-1');
  });
});

describe("the toolbar's badge", () => {
  it('names any profile but the one new tabs open in, and a removed one as such', () => {
    expect(profileBadge(DEFAULT_BROWSER_PROFILE_ID, withWork)).toBeNull();
    expect(profileBadge('work-1', withWork)).toBe('Work');
    expect(profileBadge(INCOGNITO_BROWSER_PROFILE_ID, withWork)).toBe('Incognito');
    const onWork = withDefaultProfile(withWork, 'work-1');
    expect(profileBadge('work-1', onWork)).toBeNull();
    expect(profileBadge(DEFAULT_BROWSER_PROFILE_ID, onWork)).toBe('Default');
    expect(profileBadge('gone', withWork)).toBe('Removed profile');
  });
});
