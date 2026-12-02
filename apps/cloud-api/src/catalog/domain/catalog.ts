import type { Marketplace, MarketplaceEntry, PluginProblem } from '@consola/factory-spec';

/*
 * The public plugin catalog (CON-268): what public GitHub repositories hold of agent plugins, read
 * without any credential, kept once for every workspace. It is platform data, a level above
 * workspaces, as accounts are: it belongs to no workspace, and can always be read again from
 * GitHub. A workspace keeps, in its own tables, which public marketplaces it added and which
 * plugins it installed, by this catalog's keys alone (a repository's id, a commit, a folder).
 * Every text in it is untrusted: someone else wrote it.
 */

/** A public marketplace: a repository, by its id on GitHub, at a ref (null for its default branch). */
export type CatalogKey = { repositoryId: number; ref: string | null };

/** A plugin's stored folder: a repository, a commit of it and the folder (`` for its root). */
export type ContentKey = { repository: string; commit: string; path: string };

/** A listing's key as one text, and a folder's. */
export const catalogKeyText = (key: CatalogKey): string => `${key.repositoryId} ${key.ref ?? ''}`;
export const contentKeyText = (key: ContentKey): string =>
  `${key.repository.toLowerCase()} ${key.commit} ${key.path}`;

/** Where an entry of a public marketplace led at its last sync, and what was found there. */
export type CatalogEntry =
  | { state: 'ready'; repository: string; commit: string; path: string; digest: string }
  | { state: 'refused'; problem: string; commit: string | null };

export const SYNC_STATES = ['ok', 'syncing', 'failed'] as const;
export type SyncState = (typeof SYNC_STATES)[number];

/** How a listing's syncs stand. Times are ISO. */
export type SyncFacts = {
  state: SyncState;
  problem: string | null;
  syncedAt: string | null;
  syncedCommit: string | null;
  nextSyncAt: string | null;
  startedAt: string | null;
};

/**
 * A public marketplace as its syncs stored it. `marketplace` holds every entry's own fields as their
 * author wrote them: internal, never answered or logged.
 */
export type CatalogListing = {
  repositoryId: number;
  /** As GitHub writes it, as of the last read. */
  repository: string;
  ref: string | null;
  /** The commit its list was last read at, and when. */
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
  /** Each entry's state at the last sync that finished, by its name; none yet, pending. */
  entries: Record<string, CatalogEntry>;
  sync: SyncFacts;
};

/** A public marketplace is synced at most this often for a person's add or Refresh, any workspace's. */
export const SYNC_THROTTLE_SECONDS = 10 * 60;
/** A listing synced this recently is not synced again by the daily round. */
export const DAILY_SYNC_SECONDS = 23 * 60 * 60;
/** Daily syncs are spread over this much more, by listing, so they do not all come at once. */
export const DAILY_SPREAD_SECONDS = 2 * 60 * 60;
/** A sync that failed for GitHub's not answering is tried again after this. */
export const FAILED_SYNC_RETRY_SECONDS = 60 * 60;
/** A sync started this long ago that never finished was cut off (the process stopped). */
export const SYNC_CUT_OFF_SECONDS = 60 * 60;
/** A row nothing references is dropped once nothing has for this long. */
export const UNREFERENCED_GRACE_SECONDS = 60 * 60;

/** A spread of whole seconds below `DAILY_SPREAD_SECONDS`, the same for the same key. */
function spreadOf(key: string): number {
  // FNV-1a, 32 bits: no cryptography is asked of it, only an even spread.
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash % DAILY_SPREAD_SECONDS;
}

/** When a listing synced at `now` (in seconds) syncs next on its own. */
export const nextDailySync = (key: string, now: number): number =>
  now + DAILY_SYNC_SECONDS + spreadOf(key);

/** Whether a person's add or Refresh may sync a public listing now: not within ten minutes of one. */
export function maySyncForPerson(sync: SyncFacts, now: number): boolean {
  if (sync.startedAt === null) return true;
  return now - Date.parse(sync.startedAt) / 1000 >= SYNC_THROTTLE_SECONDS;
}

/** A time in seconds, in words a page shows: its hour and minute in UTC. */
const atTime = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(11, 16)} UTC`;

/** Why a sync did not finish, in words, and when it tries again (in seconds). */
export function syncProblemOf(
  failure:
    | { kind: 'rate-limited'; resetsAt: string | null }
    | { kind: 'unavailable' }
    | { kind: 'not-found' },
  now: number,
): { problem: string; nextAt: number } {
  switch (failure.kind) {
    case 'rate-limited': {
      const resets = failure.resetsAt === null ? Number.NaN : Date.parse(failure.resetsAt) / 1000;
      const nextAt = Number.isFinite(resets) ? Math.ceil(resets) : now + FAILED_SYNC_RETRY_SECONDS;
      return {
        problem: `GitHub’s limit for reading repositories was reached. It syncs again at ${atTime(nextAt)}.`,
        nextAt,
      };
    }
    case 'unavailable': {
      const nextAt = now + FAILED_SYNC_RETRY_SECONDS;
      return { problem: `GitHub did not answer. It syncs again at ${atTime(nextAt)}.`, nextAt };
    }
    case 'not-found':
      return {
        problem:
          'Its repository cannot be read by anyone now: it is gone, or private. It keeps what ' +
          'it stored, and syncs again tomorrow.',
        nextAt: now + DAILY_SYNC_SECONDS,
      };
  }
}

/** What a plugin anyone cannot read is refused with. */
export const PRIVATE_ELSEWHERE =
  'This plugin is in a private repository of its own. Add that repository as a marketplace to ' +
  'install it.';

export const NO_SUCH_REF =
  'Its repository has no branch, tag or commit of the name its entry gives.';

/** Where an entry's plugin is, as its marketplace's list was read: never anything but GitHub. */
export type EntryPlace =
  | { kind: 'here'; sha: string | null; ref: string | null; path: string }
  | { kind: 'elsewhere'; repository: string; sha: string | null; ref: string | null; path: string }
  | { kind: 'unsupported'; message: string };

const sameRepository = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Where an entry's plugin is: a folder of the marketplace's own repository, at its list's commit
 * (or, when the entry names its own repository, at what it pins, at the list's commit for the
 * list's own ref); a folder of another; or somewhere Consola does not read from.
 */
export function placeOf(
  list: { repository: string; commit: string; ref: string | null },
  entry: MarketplaceEntry,
): EntryPlace {
  const { source } = entry;
  switch (source.kind) {
    case 'path':
      return { kind: 'here', sha: list.commit, ref: null, path: source.path };
    case 'github': {
      const at = { sha: source.sha ?? null, ref: source.ref ?? null, path: source.path ?? '' };
      if (!sameRepository(source.repository, list.repository)) {
        return { kind: 'elsewhere', repository: source.repository, ...at };
      }
      const sameRef = at.sha === null && at.ref === list.ref;
      return { kind: 'here', ...at, sha: sameRef ? list.commit : at.sha };
    }
    case 'unsupported':
      return source;
  }
}
