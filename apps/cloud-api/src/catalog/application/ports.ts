// What the public plugin catalog needs from the world outside: GitHub as anyone sees it,
// its own store, and which of its rows the workspaces use. The composition ring hands each in.

import type { Marketplace, Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import type { RunInLane } from '../../shared/lanes.js';
import type { KeptList } from '../../shared/pluginLists.js';
import type {
  FolderState,
  RowFacts,
  SyncLimits,
  SyncStop,
  WrittenRow,
} from '../../shared/pluginSync.js';
import type {
  CatalogKey,
  CatalogListing,
  ContentKey,
  ListingPart,
  PinnedContent,
  PublicReads,
  ReadyEntry,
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
  | { kind: 'resolved'; resolved: ResolvedRepository; notModifiedCalls?: number }
  | { kind: 'not-found'; notModifiedCalls?: number }
  | { kind: 'no-such-ref'; notModifiedCalls?: number }
  | RateLimited
  | { kind: 'unavailable'; notModifiedCalls?: number };

export type WantedFolder = { path: string; keep: 'files' | 'digest' };

/** What a folder held, with the paths of its files relative to it, or why it was refused. */
export type FolderRead =
  | {
      ok: true;
      files: PluginFiles;
      digest: string;
      leftOut: ReadonlyArray<{ path: string; message: string }>;
    }
  | { ok: false; message: string; skipped?: true };

export type FoldersAnswer =
  | { kind: 'read'; folders: readonly FolderRead[] }
  | { kind: 'not-found' }
  | { kind: 'too-large'; message: string }
  | RateLimited
  | { kind: 'unavailable' };

export type ReadFoldersOptions = {
  /** Stop collecting additional folders once this many kept bytes have been accumulated. */
  maxBytes?: number | undefined;
};

/**
 * GitHub as anyone sees it. Archive reads (`readFolders`) take no credential so public visibility is
 * always proved on download. Metadata reads (`resolve`, `isPublic`) may use an optional token for
 * rate-limit headroom only; private repositories are still refused.
 */
export type PublicRepositoryReader = {
  resolve(repository: string, ref: string | null): Promise<Resolved>;
  /** Whether anyone can see the repository now, and its id on GitHub: one call. */
  isPublic(
    repository: string,
  ): Promise<
    | { kind: 'public'; id: number; notModified?: true }
    | { kind: 'not-found'; notModified?: true }
    | RateLimited
    | { kind: 'unavailable' }
  >;
  readFolders(
    repository: string,
    sha: string,
    folders: readonly WantedFolder[],
    options?: ReadFoldersOptions,
  ): Promise<FoldersAnswer>;
};

declare const readAsAnyone: unique symbol;

/**
 * An answer the catalog's own reads with no credential made (`readsAsAnyone`, `publicReads.ts`),
 * and nothing else: the store takes no other, by its type and at run time.
 */
export type ReadAsAnyone<T> = T & { readonly [readAsAnyone]: true };

export type ResolvedPublic = Extract<Resolved, { kind: 'resolved' }>;

/** A list as one read with no credential found it. */
export type PublicList = {
  repositoryId: number;
  repository: string;
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
  /** The read it came from, or the public resolve confirming an unchanged commit. */
  proof: ReadAsAnyone<FoldersAnswer | ResolvedPublic>;
};

/** What a sync found: its list, and what it made of the list's entries. */
export type SyncedListing = {
  list: PublicList;
  /** True when the listing's commit and manifest did not change since the previous sync. */
  listUnchanged?: boolean;
  written: ReadonlyMap<string, WrittenRow<Plugin>>;
  /** Rows this sync reached and found right as they are. */
  unchanged: readonly string[];
  /**
   * Entries it did not reach that the list says as it did before, word for word: their rows, if
   * they have one by now, stay as they are, but for those refused before it began with no files read,
   * which are not read again until they are opened. Every other row goes.
   */
  kept: readonly string[];
  /** Of `written`, those whose own row stays in their place when there is no room for them. */
  mayStay: readonly string[];
  /** Entries refused as before, whose folder's files are dropped already. */
  dropped: readonly string[];
  /** Entries there was no room to download. */
  noRoom: readonly string[];
  /** The most its folders, and for a private one its workspace's, may hold. */
  most: Pick<SyncLimits, 'stored' | 'workspaceStored'>;
  now: string;
  nextSyncAt: string;
  /**
   * Why it left some for the next one, and how that stands, as everyone sees it: null when nothing of
   * the list itself is left.
   */
  cut: Pick<SyncStop, 'state' | 'problem'> | null;
  /** Whether the next sync begins a round of syncs, rather than go on with this one's. */
  isRoundOver: boolean;
};

/** What opening one entry read: its new row, or null when the one it has is right. */
export type EntryRead = {
  row: WrittenRow<Plugin> | null;
  /** It is refused as before, and its folder's files are dropped already. */
  dropped: boolean;
  /** Its own row stays in its place when there is no room for it. */
  mayStay: boolean;
  most: Pick<SyncLimits, 'stored' | 'workspaceStored'>;
  /**
   * Of a link, the most bytes its plugins nobody installed may hold: the rows read longest ago go
   * until they fit. Null for a kept list.
   */
  opened: { most: number; installed: ReadonlySet<string> } | null;
  now: string;
};

/**
 * Plugins' folders of one repository at one commit, as one read with no credential found them:
 * each wanted path (`paths`) is `read.folders` at its index, or, for a read that refused the whole
 * repository, a folder refused in its words.
 */
export type PublicContent = {
  repository: string;
  commit: string;
  paths: readonly string[];
  read: ReadAsAnyone<FoldersAnswer>;
  readAt: string;
  /**
   * Whether the paths are a public list's. One a private marketplace names may be its own word and
   * no repository's: then only a folder that holds files, which is public itself, is kept.
   */
  arePathsPublic: boolean;
  /** The repository's id on GitHub, as it was asked when it was read. */
  repositoryId: number;
};

/** What was last found of a repository by a name: which one it led to, and when it was public. */
export type RepositorySeen = { id: number | null; publicAt: string | null; askedAt: string };

/** The catalog's tables. A failure never carries a file's text in its message. */
export type CatalogStore = {
  /** With every plugin of its list, or, with `names`, with those alone. */
  listing(key: CatalogKey, names?: readonly string[]): Promise<CatalogListing | null>;
  /** As much of each as is asked for, with the entries its list then had: one sync's, never parts of two. */
  listings(parts: readonly ListingPart[]): Promise<CatalogListing[]>;
  /** An empty listing for each kept list that has none: it holds nothing read, and is due. */
  ensureListings(lists: readonly KeptList[], now: string): Promise<void>;
  /** Keeps a listing just read, unless there is one already. Its daily sync is at `nextSyncAt`. */
  createListing(key: CatalogKey, list: PublicList, nextSyncAt: string): Promise<void>;
  /** Marks a listing as used now, so it is not dropped before its workspace names it. */
  touchListing(key: CatalogKey): Promise<'touched' | 'missing'>;
  /**
   * Marks a listing's sync started: `busy` while another runs (one started after `cutOff` that has
   * not ended), or, with `notSince`, when one started after it. `startedAt` names this sync, and
   * `roundAt` says when the round of syncs it goes on with began, null when it begins one.
   */
  startSync(
    key: CatalogKey,
    at: { now: string; cutOff: string; notSince?: string | undefined },
  ): Promise<
    { kind: 'started'; startedAt: string; roundAt: string | null } | { kind: 'busy' | 'missing' }
  >;
  /** A listing's entries' rows, or those of `names` alone, as a sync compares with them. */
  rows(key: CatalogKey, names?: readonly string[]): Promise<Map<string, RowFacts>>;
  /**
   * Saves what the sync that started at `startedAt` found, in one transaction: `superseded`, and
   * nothing written, when another took over. An entry whose folder is not stored is left pending.
   */
  saveSync(
    key: CatalogKey,
    startedAt: string,
    synced: SyncedListing,
  ): Promise<'saved' | 'superseded'>;
  /**
   * Saves what opening one entry read, in one transaction, only while the listing's list is of
   * `listCommit`: `moved`, and nothing written, when it is of another. Room is asked as a sync's
   * save does. `row` null: its row is right as it is.
   */
  saveEntry(
    key: CatalogKey,
    listCommit: string,
    name: string,
    read: EntryRead,
  ): Promise<'saved' | 'moved'>;
  /** Keeps what was stored, and says why that sync did not finish and when it tries again. */
  saveSyncStopped(
    key: CatalogKey,
    startedAt: string,
    stopped: Pick<SyncStop, 'state' | 'problem'> & { nextSyncAt: string },
  ): Promise<void>;
  /**
   * Each named ready entry as one sync left it, where it led and what was read there together, while
   * the listing's list is of `commit`.
   */
  ready(
    key: CatalogKey,
    names: readonly string[],
    commit: string,
  ): Promise<Map<string, ReadyEntry>>;
  /** What was last found of each of these repositories, by its name in lowercase. */
  repositoriesSeen(repositories: readonly string[]): Promise<Map<string, RepositorySeen>>;
  /** Notes that anyone could see these names' repository, by its id on GitHub, at `at`. */
  notePublic(repositories: readonly string[], id: number, at: string): Promise<void>;
  /** Notes that nobody could: nothing of it is offered any more. A name not held yet is not kept. */
  noteNotPublic(repository: string): Promise<void>;
  /** Notes that a repository folders are stored of was asked for, whatever comes of it. */
  noteAsked(repository: string, at: string): Promise<void>;
  /** The id of the repository each stored folder is of, by `folderKey`, where it is known. */
  repositoryIds(keys: readonly ContentKey[]): Promise<Map<string, number>>;
  /**
   * Which of these stored folders are of a repository that its name was found to lead to, and
   * public, since `since`, by `folderKey`.
   */
  offered(keys: readonly ContentKey[], since: string): Promise<Set<string>>;
  /** A stored folder's files, or null when none of that digest are stored. */
  files(key: PinnedContent): Promise<PluginFiles | null>;
  /** Which of these folders are stored, by `folderKey`, each marked as used now. */
  contentsKnown(keys: readonly ContentKey[]): Promise<Map<string, FolderState>>;
  /** Keeps folders a read with no credential found, and says what each is: refuses anything else. */
  keepContent(content: PublicContent): Promise<Map<string, FolderState>>;
  /**
   * Marks the rows no listing and no workspace uses as unused since `now`, takes the mark off those
   * used again, and drops, in batches, those unused since before `before`. How many went.
   */
  dropUnused(used: CatalogUse, at: { now: string; before: string }): Promise<number>;
  /** Listings whose next sync is due, the most overdue first. */
  due(now: string, cutOff: string): Promise<CatalogKey[]>;
};

/** Which of the catalog's rows the workspaces use. */
export type CatalogUse = { listings: readonly CatalogKey[]; contents: readonly ContentKey[] };

/**
 * What the workspaces use of the catalog: the public sources they hold, with the name each had, the
 * entries of those they installed, and the folders their installs and their private sources' entries
 * are of, by the catalog's keys alone. Company keeps them; the ring hands this in.
 */
export type CatalogUsers = {
  /** The plugins of a listing some workspace installed, by the names it lists them under. */
  installedEntries(key: CatalogKey): Promise<string[]>;
  /** `isInstalled`: some workspace has a plugin of it installed. */
  listingsInUse(): Promise<Array<CatalogKey & { repository: string; isInstalled: boolean }>>;
  contentsInUse(): Promise<ContentKey[]>;
};

export type Clock = { nowSeconds(): number };

/**
 * Where the catalog says a sync or a read stopped on an error, filled by the ring's one logger: one
 * line, its cause as `err`, never a repository's text.
 */
export type Log = { error(message: string, fields: { err: unknown }): void };

export type CatalogPorts = {
  reader: PublicRepositoryReader;
  store: CatalogStore;
  users: CatalogUsers;
  clock: Clock;
  /** The queue every plugin sync of the process runs in. */
  run: RunInLane;
  /** Where a sync that stopped on an error is logged, with the error as `err`. */
  log: Log;
  /** Hourly read limits for public GitHub metadata calls (defaults to unauthenticated PUBLIC_READS). */
  reads?: PublicReads | undefined;
};
