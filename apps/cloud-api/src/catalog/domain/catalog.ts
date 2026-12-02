import type { Marketplace, Plugin, PluginProblem } from '@consola/factory-spec';
import { SYNC_THROTTLE_SECONDS } from '../../shared/pluginSync.js';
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

/** A public marketplace: a repository, by its id on GitHub, at a ref (null for its default branch). */
export type CatalogKey = { repositoryId: number; ref: string | null };

/** A plugin's stored folder: a repository, a commit of it and the folder (`` for its root). */
export type ContentKey = { repository: string; commit: string; path: string };

/** A stored folder, only while it holds exactly what its digest says. */
export type PinnedContent = ContentKey & { digest: string };

/** A ready entry: where it led, what its folder held there, and what was read of it. */
export type ReadyEntry = PinnedContent & { bytes: number; summary: Plugin };

/** A listing's key as one text. */
export const catalogKeyText = (key: CatalogKey): string => `${key.repositoryId} ${key.ref ?? ''}`;

/** Where an entry of a public marketplace led when a sync last reached it, and what was there. */
export type CatalogEntry =
  | { state: 'ready'; repository: string; commit: string; path: string; digest: string }
  | { state: 'refused'; problem: string; commit: string | null };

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
  /** Each entry a sync has reached, by its name; none yet, pending. */
  entries: Record<string, CatalogEntry>;
  sync: SyncFacts;
};

/** Whether a person's add or Refresh may sync a public listing now: not within ten minutes of one. */
export function maySyncForPerson(sync: SyncFacts, now: number): boolean {
  if (sync.startedAt === null) return true;
  return now - Date.parse(sync.startedAt) / 1000 >= SYNC_THROTTLE_SECONDS;
}

/** What a public marketplace anyone can no longer read says. */
export const NOT_PUBLIC =
  'Its repository cannot be read by anyone now: it is gone, or private. It keeps what it stored, ' +
  'and syncs no more until it can be read again.';

/**
 * A stored folder is offered to a workspace that does not have it only while its repository was
 * found public this long ago at most; a sync asks again of any not found so for a while. What is
 * installed stays as it is, whatever its repository is now.
 */
export const PUBLIC_HOLDS_SECONDS = 48 * 60 * 60;
export const PUBLIC_ASKED_AGAIN_SECONDS = 20 * 60 * 60;

/**
 * How many reads with no credential an hour each asker may make. GitHub allows 60 calls of its API
 * an hour to a server with none, for every workspace together, so they are shared out: a workspace's
 * adds, Refreshes and private marketplaces (an asker) get a few, all of those together leave some
 * for the daily round, and the round leaves some for them. A download is not one of GitHub's calls,
 * and is counted apart.
 */
export const PUBLIC_READS = {
  seconds: 60 * 60,
  asker: { calls: 16, downloads: 150 },
  askers: { calls: 40, downloads: 1500 },
  round: { calls: 44, downloads: 3000 },
  /** What one listing's sync may use of the round's, so no one list takes all of it. */
  roundSync: { calls: 22, downloads: 300 },
};
