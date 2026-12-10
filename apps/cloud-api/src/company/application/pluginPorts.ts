// What the plugins' use cases need from the world outside (CON-268): GitHub repositories to read
// with a workspace's own credential (`adapters/github`), the public plugin catalog every workspace
// shares (`PublicPluginCatalog`, which the composition ring hands in), and what a workspace keeps of
// its own (`adapters/persistence/plugins.ts`).

import type { Marketplace, Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import type {
  AskedPlace,
  FolderSource,
  FolderState,
  RowFacts,
  SyncFacts,
  SyncFolder,
  SyncLimits,
  SyncStop,
  WrittenRow,
} from '../../shared/pluginSync.js';
import type { PluginOfRun, ReadOfRun } from '../domain/agentRun.js';
import type {
  ApprovedInstall,
  ContentKey,
  InstalledMax,
  Listing,
  OwnContentKey,
  PluginInstall,
  ReadyEntry,
  StoredSource,
} from '../domain/plugins.js';

/** A repository as GitHub describes it, and the commit a ref of it names now. */
export type ResolvedRepository = {
  /** Its id on GitHub, which a rename keeps. */
  id: number;
  /** As GitHub writes it now, `owner/name`: a renamed repository answers to its old name too. */
  repository: string;
  private: boolean;
  defaultBranch: string;
  /** The commit, 40 hex digits. */
  sha: string;
};

/**
 * GitHub's rate limit was reached: `resetsAt` is when GitHub said it resets, or null when it did not
 * say. A sync waits until then; nothing is tried again before.
 */
export type RateLimited = { kind: 'rate-limited'; resetsAt: string | null };

/** A folder of a repository to read, `` for its root. */
export type WantedFolder = {
  path: string;
  /** `files`: its texts. `digest`: only whether it changed, so its texts are not kept in memory. */
  keep: 'files' | 'digest';
};

/** What a folder held, with the paths of its files relative to it. */
export type FolderRead =
  | {
      ok: true;
      files: PluginFiles;
      /** The same for the same files, links and binaries included, and only for those. */
      digest: string;
      /** What was left out and why: a link, which is never followed. */
      leftOut: Array<{ path: string; message: string }>;
    }
  /** More files or bytes than Consola keeps of one plugin, in words, or skipped past a read budget. */
  | { ok: false; message: string; skipped?: true };

export type ReadFoldersOptions = {
  /** Stop collecting additional folders once this many kept bytes have been accumulated. */
  maxBytes?: number | undefined;
};

/**
 * Reads GitHub repositories, and nothing else: no call leaves GitHub's own API and archive hosts.
 * With no token it reads what anyone can; a token is handed to the API alone. Neither call throws
 * for what GitHub answers, and neither logs a file's text, a token or a repository's name.
 */
export type RepositoryReader = {
  /** The repository and the commit `ref` names, or its default branch's with none. */
  resolve(
    repository: string,
    asked: { ref?: string | undefined; token?: string | undefined },
  ): Promise<
    | { kind: 'resolved'; resolved: ResolvedRepository; notModifiedCalls?: number }
    /** None of that name that the token, or anyone, can read. */
    | { kind: 'not-found'; notModifiedCalls?: number }
    /** The repository is there, and no branch, tag or commit of it has that name. */
    | { kind: 'no-such-ref'; notModifiedCalls?: number }
    | RateLimited
    | { kind: 'unavailable'; notModifiedCalls?: number }
  >;
  /** Whether anyone can see the repository now, and its id: one metadata call. */
  isPublic(
    repository: string,
    token?: string,
  ): Promise<
    | { kind: 'public'; id: number; notModified?: true }
    | { kind: 'not-found'; notModified?: true }
    | RateLimited
    | { kind: 'unavailable' }
  >;
  /** Folders of the repository at a commit, in the order asked, from one download. */
  readFolders(
    repository: string,
    sha: string,
    folders: readonly WantedFolder[],
    token?: string,
    options?: ReadFoldersOptions,
  ): Promise<
    | { kind: 'read'; folders: FolderRead[] }
    | { kind: 'not-found' }
    /** The repository is past what Consola reads of one, in words. */
    | { kind: 'too-large'; message: string }
    | RateLimited
    | { kind: 'unavailable' }
  >;
};

export type FoldersAnswer = Awaited<ReturnType<RepositoryReader['readFolders']>>;

/** GitHub's answer when a repository could not be read. */
export type Unreadable = { kind: 'not-found' } | { kind: 'unavailable' } | RateLimited;

// The public plugin catalog, as company sees it.

/** A public list in the catalog: a repository, by its id on GitHub, at a ref, or a folder of it. */
export type PublicKey = { repositoryId: number; ref: string | null; path: string };

/** How much of a public list is read: all its plugins (`names` null), or those named alone. */
export type PublicPart = PublicKey & { names: readonly string[] | null };

/** Where an entry of a public list led when it was last read. */
export type PublicEntryState =
  | {
      state: 'ready';
      repository: string;
      commit: string;
      path: string;
      digest: string;
      /** Whether its repository, the very one it was read from, was found public lately. */
      isOffered: boolean;
    }
  | { state: 'refused'; problem: string; commit: string | null };

/** How one opened plugin's reading stands. */
export type PublicReading =
  /** Its files are stored, and offered. */
  | { state: 'ready' }
  | { state: 'refused'; problem: string }
  | { state: 'reading' }
  /** A limit stops it: until when, or null when that is not known. */
  | { state: 'waiting'; resumesAt: string | null }
  /** GitHub did not answer. */
  | { state: 'failed' };

/**
 * Who a read of what is public is counted for: a workspace, and the person who asked for it, by their
 * ids alone. `person` is null for what nobody asked for (a push, a change of access, the daily round).
 */
export type PublicAsker = { workspace: string; person: string | null };

/** What a public link leads to. */
export type LinkFound = PublicKey & {
  kind: 'found';
  /** As GitHub writes it now. */
  repository: string;
  /** The one plugin of it the link names, when it is a list's own folder. */
  name: string | null;
  /** The commit GitHub has now: the stored list's, or a newer one that is not read yet. */
  commit: string;
  /** The sync of a list that moved, when one was started. */
  synced: Promise<unknown>;
};

/** A public list as the catalog's syncs stored it. */
export type PublicListing = {
  repositoryId: number;
  repository: string;
  ref: string | null;
  path: string;
  /** Empty before a kept list's first read. */
  commit: string;
  readAt: string;
  /** With the plugins of the part that was asked for. */
  marketplace: Marketplace;
  /** How many the whole list has. */
  pluginCount: number;
  problems: PluginProblem[];
  entries: Record<string, PublicEntryState>;
  sync: SyncFacts;
};

/** What one sync did, of a public marketplace or a private one. */
export type SyncAnswer =
  /** It saved what it read: all of the list, or as much as one sync could (`cut`). */
  | { kind: 'synced'; cut: boolean }
  /** Nothing was asked: another runs, or one began a short while ago. */
  | { kind: 'busy' }
  | { kind: 'missing' }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | { kind: 'failed'; failure: Unreadable };

/**
 * The public plugin catalog (`src/catalog/`), platform data above workspaces: what public GitHub
 * repositories hold, read with no credential, kept once for every workspace. Company never writes
 * it, and names its rows by their keys alone. `asker` is who a read is counted for, so that neither a
 * workspace nor a person, in however many workspaces, uses more than its part of GitHub's one limit
 * for reads with no credential.
 */
export type PublicPluginCatalog = {
  /**
   * What a link to a repository anyone can read leads to: its list, or the one plugin of a folder of
   * it, read now when the catalog has none of it. `not-found` when anyone cannot read it.
   */
  lookUp(
    repository: string,
    ref: string | null,
    path: string,
    asker: PublicAsker,
  ): Promise<
    | LinkFound
    | { kind: 'invalid'; problems: PluginProblem[] }
    /** Too many of the asker's lookups led to no list: no more is asked until then. */
    | { kind: 'too-many-failed'; resetsAt: string | null }
    | Unreadable
  >;
  /**
   * Reads one plugin of a list that someone opened, unless what is stored is right still, on what
   * the asker may have read.
   */
  read(key: PublicKey, name: string, asker: PublicAsker): Promise<PublicReading>;
  /**
   * A person's Sync now, unless one runs or began in the last ten minutes (`busy`). What a limit of
   * GitHub's, or of the asker's, stops is `failed`, with until when.
   */
  refresh(listing: PublicKey & { repository: string }, asker: PublicAsker): Promise<SyncAnswer>;
  /** As much of each as is asked for. */
  listings(parts: readonly PublicPart[]): Promise<PublicListing[]>;
  /**
   * Each named ready entry as one sync left it, where it led and what was read there together, while
   * its list is of `commit`.
   */
  ready(
    key: PublicKey,
    names: readonly string[],
    commit: string,
  ): Promise<Map<string, Omit<ReadyEntry, 'home'>>>;
  /**
   * Of those, the ones a workspace may install now: whose repository was found public in the last 20
   * hours, or that it has already (`held`). Any other is read again first, which asks.
   */
  installable(
    key: PublicKey,
    names: readonly string[],
    commit: string,
    held: readonly ContentKey[],
  ): Promise<Map<string, Omit<ReadyEntry, 'home'>>>;
  /**
   * Of these public folders, by `folderKey`, those offered to a workspace that does not have them:
   * ones whose repository, the very one they were read from, anyone was found to see lately. What is
   * installed stays, whatever its repository is now.
   */
  offered(keys: readonly ContentKey[]): Promise<ReadonlySet<string>>;
  /** A public plugin's stored files, or null when none of that digest are stored. */
  files(key: ContentKey & { digest: string }): Promise<PluginFiles | null>;
  /** Public repositories that a private marketplace's entries name, read as anyone could. */
  publicReads(asker: PublicAsker): {
    /** Where another repository's ref leads now. */
    place(repository: string, ref: string | null, path: string): Promise<AskedPlace>;
    /** Its folders, kept for every workspace when new. */
    source: FolderSource<PluginFiles>;
  };
};

// What a workspace keeps.

/** A workspace's private marketplace. */
export type PrivateKey = { workspaceId: string; sourceId: string };

/** A private listing with the repository it is of. */
export type PrivateListingOf = {
  repository: string;
  repositoryId: number;
  ref: string | null;
  listing: Listing;
};

/** A private marketplace's list, read with the workspace's credential. */
export type PrivateList = {
  /** The GitHub installation whose token read it. */
  installationId: number;
  repository: string;
  repositoryId: number;
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
};

/** What a private sync found: its list, and what it made of the list's entries. */
export type SyncedListing = {
  list: PrivateList;
  written: ReadonlyMap<string, WrittenRow<Plugin>>;
  /** Rows this sync reached and found right as they are. */
  unchanged: readonly string[];
  /** Rows it did not reach, which stay as they are. Every other row goes. */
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
  /** Why it left some for the next one, and how that stands, or null when it reached them all. */
  cut: Pick<SyncStop, 'state' | 'problem'> | null;
  /** Whether the next sync begins a round of syncs, rather than go on with this one's. */
  isRoundOver: boolean;
};

/**
 * A private marketplace's plugins' folders at one commit of its repository, read with the
 * workspace's credential: each wanted path is `read.folders` at its index, or, for a read that
 * refused the whole repository, a folder refused in its words.
 */
export type PrivateContent = {
  commit: string;
  paths: readonly string[];
  read: Extract<FoldersAnswer, { kind: 'read' | 'too-large' }>;
  readAt: string;
};

/** A source as a workspace keeps it. */
export type NewSource = Omit<StoredSource, 'listing' | 'isLost'>;

/** A workspace's source as it keeps it: a public one's listing is the catalog's. */
export type KeptSource = NewSource & { listing: Listing | null };

/**
 * What a workspace keeps, every method for that workspace alone but the two that say otherwise: the
 * marketplaces it added, the plugins it installed, and a private marketplace's listing and files. A
 * private marketplace's files are its own rows: they go with it. A failure never carries a file's
 * text in its message.
 */
export type PluginStore = {
  /**
   * The marketplaces in the order they were added, a private one with its listing, and the installs
   * in their names' order: all as they were at one moment.
   */
  everything(workspaceId: string): Promise<{ sources: KeptSource[]; installs: PluginInstall[] }>;
  /** The installs alone, in their names' order. */
  installs(workspaceId: string): Promise<PluginInstall[]>;
  /** One install, with all that was approved of it, or null when the workspace has none of that id. */
  approved(workspaceId: string, installId: string): Promise<ApprovedInstall | null>;
  /** What was read of every install, by its id: what a workspace may install bounds it. */
  installedPlugins(workspaceId: string): Promise<ReadonlyMap<string, Plugin>>;
  /**
   * Adds a source, with its list when it is private. `exists`, with the source's id, when the
   * workspace has it already, by the repository's id on GitHub and never by its name: a private one
   * whatever its ref, a link of the same ref and folder, which then has its time again. `full` when it
   * has as many of its kind as `most` says, counted so that no two adds at once pass it. A link with
   * nothing installed from it that was looked up before `unusedBefore` is none of them.
   */
  insertSource(
    added: NewSource,
    privateList: PrivateList | null,
    most: { private: number; links: number; unusedBefore: string },
  ): Promise<{ kind: 'inserted' | 'exists'; sourceId: string } | { kind: 'full' }>;
  /**
   * Removes a private source, unless a plugin of it is installed. Its listing and files go in the
   * same transaction. A public one is `not_found`.
   */
  removePrivateSource(
    workspaceId: string,
    sourceId: string,
  ): Promise<'removed' | 'not_found' | 'in_use'>;
  /**
   * Every workspace's: drops the public sources nothing is installed from that were looked up before
   * `before`. How many went.
   */
  dropUnusedSources(before: string): Promise<number>;
  /**
   * In one transaction, the installs, and, for a private marketplace, only while its list is of
   * `commit` and the files are stored: `already_installed` when the first is installed already,
   * `changed` when one it needs is, or one it relies on is gone, or the list moved or can no longer be read, or the marketplace is
   * gone; `full` when the workspace would have more than `most`, or its installs hold more together,
   * counted so that no two installs at once pass it. Nothing is written unless all of it is.
   */
  insertInstalls(
    installs: readonly ApprovedInstall[],
    at: {
      /** A kept list's source, written with the installs when the workspace has no row of it. */
      source: NewSource | null;
      privateList: { key: PrivateKey; commit: string } | null;
      /** The installs these need, by their ids. */
      relies: readonly string[];
      most: InstalledMax;
    },
  ): Promise<'inserted' | 'already_installed' | 'changed' | 'full'>;
  /**
   * In one transaction: moves an install to other stored files, and adds the installs it newly
   * needs. `changed`, and nothing written, when it is not at `fromCommit` any more, or for what
   * `insertInstalls` answers so. A private one's earlier files go with it, unless an entry or
   * another install is of them.
   */
  replaceInstall(
    updated: ApprovedInstall,
    added: readonly ApprovedInstall[],
    at: {
      fromCommit: string;
      privateList: { key: PrivateKey; commit: string } | null;
      relies: readonly string[];
      most: InstalledMax;
    },
  ): Promise<'replaced' | 'changed' | 'full'>;
  /**
   * Removes an install, unless `isNeeded` says others need it, of the installs as they are then,
   * which stay so until it is gone. A private one's files go with it, unless an entry or another
   * install is of them.
   */
  removeInstall(
    workspaceId: string,
    installId: string,
    isNeeded: (installs: readonly PluginInstall[]) => boolean,
  ): Promise<'removed' | 'needed' | 'not_found'>;

  /**
   * Each named ready entry of a private list as one sync left it, where it led and what was read
   * there together, while the list is of `commit`.
   */
  privateReady(
    key: PrivateKey,
    names: readonly string[],
    commit: string,
  ): Promise<Map<string, ReadyEntry>>;
  /** A private plugin's stored files, or null when none of that digest are stored. */
  privateFiles(
    key: PrivateKey,
    content: OwnContentKey & { digest: string },
  ): Promise<PluginFiles | null>;
  /** A private listing, with the repository it is of. */
  privateListing(key: PrivateKey): Promise<PrivateListingOf | null>;
  /** A private listing's entries' rows, as a sync compares with them. */
  rows(key: PrivateKey): Promise<Map<string, RowFacts>>;
  /**
   * Marks a private listing's sync started: `busy` while another runs (one started after `cutOff`
   * that has not ended), or, with `notSince`, when one started after it. `startedAt` names this
   * sync, and `roundAt` says when the round of syncs it goes on with began, null when it begins one.
   */
  startSync(
    key: PrivateKey,
    at: { now: string; cutOff: string; notSince?: string | undefined },
  ): Promise<
    { kind: 'started'; startedAt: string; roundAt: string | null } | { kind: 'busy' | 'missing' }
  >;
  /** A push came that no sync read yet: the listing is due. */
  wantSync(key: PrivateKey): Promise<void>;
  /**
   * Saves what the sync that started at `startedAt` found, in one transaction: `superseded`, and
   * nothing written, when another took over or the marketplace is gone. An entry whose folder is
   * not stored is left pending.
   */
  saveSync(
    key: PrivateKey,
    startedAt: string,
    synced: SyncedListing,
  ): Promise<'saved' | 'superseded'>;
  /**
   * Keeps what was stored, and says why that sync did not finish and when it tries again, and, when
   * it could tell, whether its repository can no longer be read (`lost`).
   */
  saveSyncStopped(
    key: PrivateKey,
    startedAt: string,
    stopped: Pick<SyncStop, 'state' | 'problem'> & { nextSyncAt: string; lost?: boolean },
  ): Promise<void>;
  /**
   * Bytes the workspace's other private marketplaces and all its installs make Consola keep, by the
   * rule `keptOf` holds.
   */
  bytesOfOthers(key: PrivateKey): Promise<number>;
  /** Which of these private folders are stored, by `folderKey`, each marked as found now. */
  contentsKnown(
    key: PrivateKey,
    folders: readonly SyncFolder[],
    now: string,
  ): Promise<Map<string, FolderState>>;
  /** Keeps private folders, and says what each is, in order: `gone` with their marketplace. */
  keepContent(key: PrivateKey, content: PrivateContent): Promise<FolderState[] | 'gone'>;
  /**
   * Every workspace's, or one marketplace's: drops the private folders that no entry and no install
   * is of and no sync found since `before`. It needs no sync to have finished. How many went.
   */
  dropUnused(before: string, only?: PrivateKey): Promise<number>;
  /** Every workspace's private listings whose next sync is due, the most overdue first. */
  due(now: string, cutOff: string): Promise<PrivateKey[]>;
  /** A workspace's private marketplaces, or those of a repository by its id on GitHub, with refs. */
  privateSourcesOf(
    workspaceId: string,
    repositoryId?: number,
  ): Promise<Array<{ sourceId: string; ref: string | null }>>;
};

/**
 * A plugin installed for a workspace, as an agent run's start finds it: what it would be given is
 * known by its size before anything of it is read (`carried`). Every text of it is untrusted: it was
 * written in someone else's repository.
 */
export type InstalledForRun = PluginOfRun & {
  /** The rest of it, as it was approved, or null when its files are not stored. */
  read(): Promise<ReadOfRun | null>;
};

/**
 * Every plugin installed for a workspace, in their names' order, none of them read yet. It asks
 * GitHub nothing and reads no other workspace's.
 */
export type InstalledPlugins = (workspaceId: string) => Promise<readonly InstalledForRun[]>;
