/**
 * The in-app browser's profiles, as t3code has them: each keeps its own
 * cookies and logins. Two are built in and always there: Default, which keeps
 * what the browser kept before profiles existed, and Incognito, held in memory
 * and gone when the app quits. The person adds their own in Settings › Browser.
 *
 * One list for the app, but each workspace has a partition of its own per
 * profile (`browserProfilePartition`), so logins stay per workspace as they
 * always were. No IO and no Node or DOM imports: main, the renderer and tests
 * all read it.
 */

import { BROWSER_PARTITION_PREFIX, browserPartitionFor } from './browser';

export const DEFAULT_BROWSER_PROFILE_ID = 'default';
export const INCOGNITO_BROWSER_PROFILE_ID = 'incognito';

/** The person's own profiles, as t3code caps them. */
export const BROWSER_PROFILE_MAX_COUNT = 24;
export const BROWSER_PROFILE_NAME_MAX_LENGTH = 48;

/** What a new profile is called, with a number after it when that name is taken. */
export const NEW_BROWSER_PROFILE_NAME = 'New profile';

/** Persistent profiles keep their data on disk; the one incognito profile keeps it in memory. */
export type BrowserProfileKind = 'persistent' | 'incognito';

export interface BrowserProfile {
  id: string;
  name: string;
  kind: BrowserProfileKind;
}

export const BUILT_IN_BROWSER_PROFILES: readonly BrowserProfile[] = [
  { id: DEFAULT_BROWSER_PROFILE_ID, name: 'Default', kind: 'persistent' },
  { id: INCOGNITO_BROWSER_PROFILE_ID, name: 'Incognito', kind: 'incognito' },
];

/** The profiles' part of the preferences main keeps. */
export interface BrowserProfileSettings {
  /** The person's own profiles, in the order they were added. The built-in two are never stored. */
  browserProfiles: BrowserProfile[];
  /** The profile a new tab opens in: Default or one of the person's, never Incognito. */
  browserDefaultProfileId: string;
}

export function isBuiltInBrowserProfileId(id: string): boolean {
  return BUILT_IN_BROWSER_PROFILES.some((profile) => profile.id === id);
}

/**
 * A profile id main made for one of the person's profiles (a UUID). It goes
 * into a partition's name, so it is held to letters, digits and dashes, and a
 * built-in id is never one.
 */
export function isUserProfileId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(value) &&
    !isBuiltInBrowserProfileId(value)
  );
}

/** A name as a profile keeps it: trimmed and at most 48 characters; null when nothing is left. */
export function profileName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH).trim();
  return name === '' ? null : name;
}

/** Every profile a tab may be opened in: the built-in two first, then the person's. */
export function resolveBrowserProfiles(user: readonly BrowserProfile[]): BrowserProfile[] {
  return [...BUILT_IN_BROWSER_PROFILES, ...user];
}

/** The ids of every profile a tab may be opened in. */
export function browserProfileIds(
  settings: Pick<BrowserProfileSettings, 'browserProfiles'>,
): string[] {
  return resolveBrowserProfiles(settings.browserProfiles).map((profile) => profile.id);
}

/** The profile a new tab opens in: the person's choice while it is still there, else Default. */
export function defaultBrowserProfileId(settings: BrowserProfileSettings): string {
  const id = settings.browserDefaultProfileId;
  return settings.browserProfiles.some((profile) => profile.id === id)
    ? id
    : DEFAULT_BROWSER_PROFILE_ID;
}

/** What a profile is called, or null when no profile has that id. */
export function browserProfileName(
  settings: Pick<BrowserProfileSettings, 'browserProfiles'>,
  id: string,
): string | null {
  return resolveBrowserProfiles(settings.browserProfiles).find((p) => p.id === id)?.name ?? null;
}

/**
 * What the browser's toolbar calls a tab's profile, as t3code does: nothing
 * for a tab in the profile new tabs open in, the profile's name for any other,
 * and "Removed profile" for one that is gone.
 */
export function profileBadge(profileId: string, settings: BrowserProfileSettings): string | null {
  if (profileId === defaultBrowserProfileId(settings)) return null;
  return browserProfileName(settings, profileId) ?? 'Removed profile';
}

/**
 * The person's profiles as a stored file holds them: each with a valid id and
 * name, no id twice, at most `BROWSER_PROFILE_MAX_COUNT`. One malformed entry
 * costs only itself. The file is an ordinary file a person can edit.
 */
export function normalizeBrowserProfiles(value: unknown): BrowserProfile[] {
  if (!Array.isArray(value)) return [];
  const profiles: BrowserProfile[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    const { id, name } = raw as Record<string, unknown>;
    const kept = profileName(name);
    if (!isUserProfileId(id) || seen.has(id) || kept === null) continue;
    seen.add(id);
    // Only the built-in Incognito profile is held in memory.
    profiles.push({ id, name: kept, kind: 'persistent' });
    if (profiles.length === BROWSER_PROFILE_MAX_COUNT) break;
  }
  return profiles;
}

/** The profiles' preferences as stored, falling back per field. A default that is not one of the profiles is Default. */
export function normalizeBrowserProfileSettings(
  row: Record<string, unknown>,
): BrowserProfileSettings {
  const browserProfiles = normalizeBrowserProfiles(row.browserProfiles);
  const stored = row.browserDefaultProfileId;
  const browserDefaultProfileId =
    typeof stored === 'string' && browserProfiles.some((profile) => profile.id === stored)
      ? stored
      : DEFAULT_BROWSER_PROFILE_ID;
  return { browserProfiles, browserDefaultProfileId };
}

/** "New profile", or "New profile 2", 3 and so on: the first name no profile has. */
export function nextProfileName(
  profiles: readonly BrowserProfile[],
  base: string = NEW_BROWSER_PROFILE_NAME,
): string {
  const taken = new Set(resolveBrowserProfiles(profiles).map((profile) => profile.name));
  let name = base;
  for (let index = 2; taken.has(name); index += 1) name = `${base} ${index}`;
  return name;
}

/** Adds a blank profile with the id main made; null at the cap or for an id that is no profile id. */
export function withNewProfile(
  settings: BrowserProfileSettings,
  id: string,
): { settings: BrowserProfileSettings; profile: BrowserProfile } | null {
  const { browserProfiles } = settings;
  if (browserProfiles.length >= BROWSER_PROFILE_MAX_COUNT || !isUserProfileId(id)) return null;
  if (browserProfiles.some((profile) => profile.id === id)) return null;
  const profile: BrowserProfile = {
    id,
    name: nextProfileName(browserProfiles),
    kind: 'persistent',
  };
  return { settings: { ...settings, browserProfiles: [...browserProfiles, profile] }, profile };
}

/** Renames one of the person's profiles. The built-in two keep their names, and an empty name changes nothing. */
export function withProfileRenamed(
  settings: BrowserProfileSettings,
  id: unknown,
  name: unknown,
): BrowserProfileSettings {
  const kept = profileName(name);
  if (kept === null || !settings.browserProfiles.some((profile) => profile.id === id)) {
    return settings;
  }
  return {
    ...settings,
    browserProfiles: settings.browserProfiles.map((profile) =>
      profile.id === id ? { ...profile, name: kept } : profile,
    ),
  };
}

/** Makes a profile the one new tabs open in: Default or one of the person's, never Incognito. */
export function withDefaultProfile(
  settings: BrowserProfileSettings,
  id: unknown,
): BrowserProfileSettings {
  const listed =
    id === DEFAULT_BROWSER_PROFILE_ID || settings.browserProfiles.some((p) => p.id === id);
  if (!listed || typeof id !== 'string') return settings;
  return { ...settings, browserDefaultProfileId: id };
}

/** Drops one of the person's profiles. New tabs open in Default again if it was the default. */
export function withProfileRemoved(
  settings: BrowserProfileSettings,
  id: unknown,
): BrowserProfileSettings {
  if (!settings.browserProfiles.some((profile) => profile.id === id)) return settings;
  return {
    browserProfiles: settings.browserProfiles.filter((profile) => profile.id !== id),
    browserDefaultProfileId:
      settings.browserDefaultProfileId === id
        ? DEFAULT_BROWSER_PROFILE_ID
        : settings.browserDefaultProfileId,
  };
}

// --- Partitions ---

/** What every Incognito partition's name starts with: no `persist:`, so Electron keeps it in memory. */
const INCOGNITO_PARTITION_PREFIX = BROWSER_PARTITION_PREFIX.replace(/^persist:/, '');

/**
 * The profile a tab is in. A tab stored before profiles existed names none,
 * and is in Default, as every tab was then.
 */
export function tabProfileId(tab: { profileId?: string }): string {
  return tab.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
}

/**
 * The partition a profile's pages live in, in one workspace. Default keeps the
 * workspace's partition from before profiles (`browserPartitionFor`), so its
 * logins carry over; a person's profile has one beside it; Incognito's has no
 * `persist:`, so nothing of it reaches the disk. A workspace id is a UUID, which
 * never holds `-p-`, so no two workspaces' partitions are ever one.
 */
export function browserProfilePartition(workspaceId: string, profileId: string): string {
  if (profileId === DEFAULT_BROWSER_PROFILE_ID) return browserPartitionFor(workspaceId);
  if (profileId === INCOGNITO_BROWSER_PROFILE_ID) {
    return `${INCOGNITO_PARTITION_PREFIX}${workspaceId}-incognito`;
  }
  return `${browserPartitionFor(workspaceId)}-p-${profileId}`;
}

/** Every partition a workspace's pages may live in: one per profile. */
export function workspaceProfilePartitions(
  workspaceId: string,
  profileIds: readonly string[],
): string[] {
  return profileIds.map((profileId) => browserProfilePartition(workspaceId, profileId));
}

/** Whether a partition is one of this workspace's, for a profile that exists. */
export function isWorkspaceProfilePartition(
  partition: string | undefined,
  workspaceId: string,
  profileIds: readonly string[],
): boolean {
  return (
    partition !== undefined &&
    workspaceProfilePartitions(workspaceId, profileIds).includes(partition)
  );
}
