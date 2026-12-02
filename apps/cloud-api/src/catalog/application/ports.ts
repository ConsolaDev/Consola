// What the public plugin catalog needs from the world outside (CON-268): GitHub as anyone sees it,
// its own store, and which of its rows the workspaces use. The composition ring hands each in.

import type { Marketplace, Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import type {
  CatalogEntry,
  CatalogKey,
  CatalogListing,
  ContentKey,
  SyncFacts,
} from '../domain/catalog.js';

/** A repository as GitHub describes it to anyone, and the commit a ref of it names now. */
export type ResolvedRepository = {
  id: number;
  /** As GitHub writes it now, `owner/name`. */
  repository: string;
  private: boolean;
  defaultBranch: string;
  sha: string;
};

/** GitHub's rate limit: when it resets, or null when GitHub did not say. */
export type RateLimited = { kind: 'rate-limited'; resetsAt: string | null };

export type Resolved =
  | { kind: 'resolved'; resolved: ResolvedRepository }
  | { kind: 'not-found' }
  | { kind: 'no-such-ref' }
  | RateLimited
  | { kind: 'unavailable' };

export type WantedFolder = { path: string; keep: 'files' | 'digest' };

/** What a folder held, with the paths of its files relative to it, or why it was refused. */
export type FolderRead =
  | {
      ok: true;
      files: PluginFiles;
      digest: string;
      leftOut: Array<{ path: string; message: string }>;
    }
  | { ok: false; message: string };

export type FoldersAnswer =
  | { kind: 'read'; folders: FolderRead[] }
  | { kind: 'not-found' }
  | { kind: 'too-large'; message: string }
  | RateLimited
  | { kind: 'unavailable' };

/**
 * GitHub as anyone sees it. No read takes a credential: none is ever handed to the catalog, so
 * nothing it stores was read with one.
 */
export type PublicRepositoryReader = {
  resolve(repository: string, ref: string | null): Promise<Resolved>;
  readFolders(
    repository: string,
    sha: string,
    folders: readonly WantedFolder[],
  ): Promise<FoldersAnswer>;
};

declare const readAsAnyone: unique symbol;

/**
 * An answer the catalog's own reads with no credential made (`readsAsAnyone`, `publicReads.ts`),
 * and nothing else: the store takes no other, by its type and at run time.
 */
export type ReadAsAnyone<T> = T & { readonly [readAsAnyone]: true };

/** A listing a person's add just read, before any of its plugins is stored. */
export type NewListing = Omit<CatalogListing, 'entries' | 'sync'> & { sync: SyncFacts };

/** An entry's state as a sync stores it: a ready one with what was read of it with its entry. */
export type SyncedEntry =
  | (Extract<CatalogEntry, { state: 'ready' }> & { summary: Plugin })
  | (Extract<CatalogEntry, { state: 'refused' }> & {
      /** Its refused folder, when a folder was what was refused, so it is not downloaded again. */
      folder?: { repository: string; path: string } | undefined;
    });

/** What a sync that finished found. */
export type SyncedListing = {
  repository: string;
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
  entries: Record<string, SyncedEntry>;
  syncedAt: string;
  nextSyncAt: string;
};

/** What a stored folder is: files, or why they were not kept. */
export type StoredContent = { state: 'read'; digest: string } | { state: 'refused'; problem: string };

/**
 * Plugins' folders of one repository at one commit, as one read with no credential found them:
 * each wanted path (`paths`) is `read.folders` at its index, or, for a read that refused the whole
 * repository, a folder refused in its words.
 */
export type PublicContent = {
  repository: string;
  commit: string;
  paths: readonly string[];
  read: ReadAsAnyone<Extract<FoldersAnswer, { kind: 'read' | 'too-large' }>>;
  readAt: string;
};

/** The catalog's tables. A failure never carries a file's text in its message. */
export type CatalogStore = {
  listing(key: CatalogKey): Promise<CatalogListing | null>;
  listings(keys: readonly CatalogKey[]): Promise<CatalogListing[]>;
  /** Keeps a listing a person's add just read, unless there is one already. */
  createListing(
    key: CatalogKey,
    listing: NewListing,
    proof: ReadAsAnyone<FoldersAnswer>,
  ): Promise<void>;
  /**
   * Marks a listing's sync started: `busy` while another runs (one started after `cutOff` that has
   * not ended), or, with `notSince`, when one started after it.
   */
  startSync(
    key: CatalogKey,
    at: { now: string; cutOff: string; notSince?: string | undefined },
  ): Promise<'started' | 'busy' | 'missing'>;
  /**
   * Saves what a sync found, its entries replaced. `proof` is the read its list came from, or null
   * when it was read at the commit already stored, which is kept as it was.
   */
  saveSync(
    key: CatalogKey,
    synced: SyncedListing,
    proof: ReadAsAnyone<FoldersAnswer> | null,
  ): Promise<'saved' | 'missing'>;
  /** Keeps what was stored, and says why the sync did not finish and when it tries again. */
  saveSyncFailed(key: CatalogKey, failure: { problem: string; nextSyncAt: string }): Promise<void>;
  /** What each named entry of a listing was read as at its last sync. */
  summaries(key: CatalogKey, names: readonly string[]): Promise<Map<string, Plugin>>;
  /** A stored folder's files, or null when none are stored. */
  files(key: ContentKey): Promise<PluginFiles | null>;
  /** Which of these folders are stored, by `contentKeyText`, and what each is. */
  contentsKnown(keys: readonly ContentKey[]): Promise<Map<string, StoredContent>>;
  /** Keeps folders a read with no credential found: refuses anything else. */
  keepContent(content: PublicContent): Promise<void>;
  /**
   * Marks the rows no listing and no workspace uses as unused since `now`, takes the mark off those
   * used again, and drops, in batches, those unused since before `before`. How many went.
   */
  dropUnused(used: CatalogUse, at: { now: string; before: string }): Promise<number>;
  /** Listings whose next sync is due, the most overdue first. */
  due(now: string, cutOff: string, limit: number): Promise<CatalogKey[]>;
};

/** Which of the catalog's rows the workspaces use. */
export type CatalogUse = { listings: CatalogKey[]; contents: ContentKey[] };

/**
 * What the workspaces use of the catalog: the public marketplaces they added, and the folders
 * their installs and their private marketplaces' entries are of, by the catalog's keys alone.
 * Company keeps them; the ring hands this in.
 */
export type CatalogUsers = {
  listingsInUse(): Promise<CatalogKey[]>;
  contentsInUse(): Promise<ContentKey[]>;
};

export type Clock = { nowSeconds(): number };

/** Runs work after any other the process runs through it: one sync at a time. */
export type Serial = <T>(work: () => Promise<T>) => Promise<T>;
