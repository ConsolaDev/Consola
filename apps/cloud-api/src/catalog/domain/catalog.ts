import type { Marketplace, Plugin, PluginProblem } from '@consola/factory-spec';
import { SYNC_CUT_OFF_SECONDS, SYNC_THROTTLE_SECONDS } from '../../shared/pluginSync.js';
import type { SyncFacts } from '../../shared/pluginSync.js';

/*
 * The public plugin catalog (CON-268): what public GitHub repositories hold of agent plugins, read
 * without any credential, kept once for every workspace. It is platform data, a level above
 * workspaces, as accounts are: it belongs to no workspace. Not all of it can be read again: a
 * repository may turn private, be deleted or be pushed over, and an install then rests on what is
 * stored here alone. A workspace keeps, in its own tables, which public marketplaces it added and which
 * plugins it installed, by this catalog's keys alone (a repository's id, a commit, a folder).
 * Every text in it is untrusted: someone else wrote it.
 */

/**
 * A public list of plugins: a repository, by its id on GitHub, at a ref (null for its default
 * branch), and the folder a link names, which is a list of that one plugin (`` for the repository).
 */
export type CatalogKey = { repositoryId: number; ref: string | null; path: string };

/** A plugin's stored folder: a repository, a commit of it and the folder (`` for its root). */
export type ContentKey = { repository: string; commit: string; path: string };

/** A stored folder, only while it holds exactly what its digest says. */
export type PinnedContent = ContentKey & { digest: string };

/** A ready entry: where it led, what its folder held there, and what was read of it. */
export type ReadyEntry = PinnedContent & { bytes: number; summary: Plugin };

/** A listing's key as one text. */
export const catalogKeyText = (key: CatalogKey): string =>
  `${key.repositoryId} ${key.ref ?? ''} ${key.path}`;

/** Where an entry led when it was last read, and what was there. */
export type CatalogEntry =
  | { state: 'ready'; repository: string; commit: string; path: string; digest: string }
  | { state: 'refused'; problem: string; commit: string | null };

/**
 * How much of a list is read: all its plugins (`names` null), or those named alone. A list may hold
 * more than a megabyte, so what needs a plugin or two of it, or none, reads no more.
 */
export type ListingPart = CatalogKey & { names: readonly string[] | null };

/**
 * A public marketplace as its syncs stored it: all of it, or a part (`ListingPart`), whose
 * `marketplace.plugins` and `entries` hold the plugins named alone. `marketplace` holds every entry's
 * own fields as their author wrote them: internal, never answered or logged.
 */
export type CatalogListing = {
  repositoryId: number;
  /** As GitHub writes it, as of the last read. */
  repository: string;
  ref: string | null;
  path: string;
  /** The commit its list was last read at (empty before the first read of a kept list), and when. */
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  /** How many plugins the whole list has, whatever part of it was read. */
  pluginCount: number;
  problems: PluginProblem[];
  /** Each entry that was read, by its name; none yet, not read. */
  entries: Record<string, CatalogEntry>;
  sync: SyncFacts;
};

/** Whether a person's add or Refresh may sync a public listing now: not within ten minutes of one. */
export function maySyncForPerson(sync: SyncFacts, now: number): boolean {
  if (sync.startedAt === null) return true;
  return now - Date.parse(sync.startedAt) / 1000 >= SYNC_THROTTLE_SECONDS;
}

/** The same, and no sync of it runs: one that started long ago and never finished was cut off. */
export function mayStartForPerson(sync: SyncFacts, now: number): boolean {
  const isRunning =
    sync.state === 'syncing' &&
    sync.startedAt !== null &&
    now - Date.parse(sync.startedAt) / 1000 < SYNC_CUT_OFF_SECONDS;
  return !isRunning && maySyncForPerson(sync, now);
}

/** What a public marketplace anyone can no longer read says. */
export const NOT_PUBLIC =
  'Its repository cannot be read by anyone now: it is gone, or private. It keeps what it stored, ' +
  'and syncs no more until it can be read again.';

/**
 * A stored folder is shown to a workspace that does not have it only while its repository was found
 * public at most `PUBLIC_HOLDS_SECONDS` ago, and is previewed and installed only while that was at
 * most `PUBLIC_ASKED_AGAIN_SECONDS` ago: after that it is asked again first. What is installed stays
 * as it is, whatever its repository is now.
 */
export const PUBLIC_HOLDS_SECONDS = 48 * 60 * 60;
export const PUBLIC_ASKED_AGAIN_SECONDS = 20 * 60 * 60;
/**
 * A list Consola keeps is synced this often, sooner than any other: its sync finds its repository
 * public again before `PUBLIC_ASKED_AGAIN_SECONDS` are over, so its own plugins take no call to install.
 */
export const KEPT_SYNC_SECONDS = 18 * 60 * 60;

/**
 * How many reads with no credential an hour each asker may make. GitHub allows 60 calls of its API
 * an hour to a server with none, for every workspace together, so they are shared out: what a
 * workspace's people open, look up and sync gets a few (`asker`), and so does a person across every
 * workspace they make. All of those together leave some for what nobody asked for: the daily round of
 * public lists (`round`) and workspaces' private syncs (`automatic`: a push, a change of access, their
 * own daily turn). The three add up to the 60, so none keeps another from its part. A download is not
 * one of GitHub's calls, and is
 * counted apart, and so are lookups that led to no list (`failed`): names nobody has cost everyone's
 * share little, and one person's leave their workspace's others theirs. A token for the calls alone would change these numbers and the reader the ring hands
 * in, and nothing else.
 */
export const PUBLIC_READS = {
  seconds: 60 * 60,
  /** One workspace, and one person, each. */
  asker: { calls: 20, downloads: 40 },
  /** Lookups that led to no list: a person's, so that one takes few of a workspace's, and all of its. */
  failed: { person: 5, workspace: 15 },
  askers: { calls: 44, downloads: 600 },
  /** The daily round: for each kept list, and for each link of one round, the two calls of a list. */
  round: { calls: 12, downloads: 240 },
  /** What one listing's sync may use of the round's, so no one list takes all of it. */
  roundSync: { calls: 8, downloads: 100 },
  /** Of the round's, the links': the rest is left for the lists Consola keeps. */
  links: { calls: 8, downloads: 200 },
  /** Every workspace's private syncs that nobody asked for, and one workspace's of those. */
  automatic: { calls: 4, downloads: 60 },
  automaticOfWorkspace: { calls: 2, downloads: 20 },
};

export type PublicReads = typeof PUBLIC_READS;

/**
 * Scaled hourly read limits when `GITHUB_PUBLIC_CATALOG_TOKEN` is configured for public catalog
 * metadata calls (GitHub allows 5,000 authenticated REST calls/hour vs. 60 unauthenticated).
 * Archive downloads remain unauthenticated on `codeload.github.com`, so download and failed-lookup
 * budgets remain unchanged.
 */
export const AUTHENTICATED_PUBLIC_READS: PublicReads = {
  seconds: PUBLIC_READS.seconds,
  asker: { calls: 400, downloads: PUBLIC_READS.asker.downloads },
  failed: { ...PUBLIC_READS.failed },
  askers: { calls: 3520, downloads: PUBLIC_READS.askers.downloads },
  round: { calls: 960, downloads: PUBLIC_READS.round.downloads },
  roundSync: { calls: 320, downloads: PUBLIC_READS.roundSync.downloads },
  links: { calls: 640, downloads: PUBLIC_READS.links.downloads },
  automatic: { calls: 320, downloads: PUBLIC_READS.automatic.downloads },
  automaticOfWorkspace: { calls: 80, downloads: PUBLIC_READS.automaticOfWorkspace.downloads },
};

/** How many of one workspace's opened plugins may wait to be read at once. */
export const READS_WAITING_MAX = 10;
/** How many workspaces' opened plugins are read at a time. */
export const READS_AT_ONCE = 4;
/** How many links one daily round syncs, after the kept lists: the rest wait for the next. */
export const LINKS_PER_ROUND = 4;
