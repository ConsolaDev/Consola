// What the plugins' use cases need from the world outside (CON-268): GitHub repositories to read
// with a workspace's own credential (`adapters/github`), the public plugin catalog every workspace
// shares (`PublicPluginCatalog`, which the composition ring hands in), and what a workspace keeps of
// its own (`adapters/persistence/plugins.ts`).

import type {
  Marketplace,
  MarketplaceEntry,
  Plugin,
  PluginFiles,
  PluginProblem,
} from '@consola/factory-spec';
import type {
  ContentKey,
  EntryState,
  Listing,
  PluginInstall,
  StoredMarketplace,
  SyncFacts,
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
  /** More files or bytes than Consola keeps of one plugin, in words. */
  | { ok: false; message: string };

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
    | { kind: 'resolved'; resolved: ResolvedRepository }
    /** None of that name that the token, or anyone, can read. */
    | { kind: 'not-found' }
    /** The repository is there, and no branch, tag or commit of it has that name. */
    | { kind: 'no-such-ref' }
    | RateLimited
    | { kind: 'unavailable' }
  >;
  /** Folders of the repository at a commit, in the order asked, from one download. */
  readFolders(
    repository: string,
    sha: string,
    folders: readonly WantedFolder[],
    token?: string,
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
export type Unreadable =
  | { kind: 'not-found' }
  | { kind: 'unavailable' }
  | { kind: 'rate-limited'; resetsAt: string | null };

// The public plugin catalog, as company sees it.

/** A public marketplace in the catalog: a repository, by its id on GitHub, at a ref. */
export type PublicKey = { repositoryId: number; ref: string | null };

/** Where an entry of a public marketplace led at its last sync. */
export type PublicEntryState =
  | { state: 'ready'; repository: string; commit: string; path: string; digest: string }
  | { state: 'refused'; problem: string; commit: string | null };

/** A public marketplace as the catalog's syncs stored it. */
export type PublicListing = {
  repositoryId: number;
  repository: string;
  ref: string | null;
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
  entries: Record<string, PublicEntryState>;
  sync: SyncFacts;
};

/** What a sync of the catalog did. */
export type PublicSyncAnswer =
  | { kind: 'synced' }
  | { kind: 'busy' }
  | { kind: 'missing' }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | { kind: 'failed'; failure: Unreadable; problem: string };

/** What a stored folder is: files, or why they were not kept. */
export type StoredContent = { state: 'read'; digest: string } | { state: 'refused'; problem: string };

/**
 * The public plugin catalog (`src/catalog/`), platform data above workspaces: what public GitHub
 * repositories hold, read with no credential, kept once for every workspace. Company never writes
 * it, and names its rows by their keys alone.
 */
export type PublicPluginCatalog = {
  /**
   * A person's add of a repository anyone can read by that name: its listing, read now when the
   * catalog has none, and synced at most once in ten minutes. `not-found` when anyone cannot.
   */
  open(
    repository: string,
    ref: string | null,
  ): Promise<
    | { kind: 'opened'; repositoryId: number; repository: string; synced: Promise<PublicSyncAnswer> }
    | { kind: 'invalid'; problems: PluginProblem[] }
    | Unreadable
  >;
  /** A person's Refresh: a sync, unless one began in the last ten minutes. */
  refresh(key: PublicKey): Promise<PublicSyncAnswer>;
  listings(keys: readonly PublicKey[]): Promise<PublicListing[]>;
  /** What each named entry was read as at its listing's last sync. */
  summaries(key: PublicKey, names: readonly string[]): Promise<Map<string, Plugin>>;
  /** A public plugin's stored files, or null when none are stored. */
  files(key: ContentKey): Promise<PluginFiles | null>;
  /** Where another repository's ref leads now, read as anyone could, for a private marketplace's entry. */
  resolvePublic(
    repository: string,
    ref: string | null,
  ): Promise<
    | { kind: 'resolved'; repository: string; commit: string }
    | { kind: 'refused'; problem: string }
    | Unreadable
  >;
  /** Public plugins' folders of one repository at one commit, kept for every workspace when new. */
  publicFolders(
    repository: string,
    commit: string,
    paths: readonly string[],
  ): Promise<
    | {
        kind: 'read';
        folders: Map<string, { content: StoredContent; files: PluginFiles | null }>;
      }
    | { kind: 'refused'; problem: string }
    | Unreadable
  >;
};

// What a workspace keeps.

/** A workspace's private marketplace's listing. */
export type PrivateKey = { workspaceId: string; marketplaceId: string };

/** A private listing with the repository it is of. */
export type PrivateListingOf = {
  repository: string;
  repositoryId: number;
  ref: string | null;
  listing: Listing;
};

/** A private listing a person's add just read, before any of its plugins is stored. */
export type NewListing = {
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
  sync: SyncFacts;
};

/** An entry's state as a sync stores it: a ready one with what was read of it with the entry. */
export type SyncedEntry =
  | (Extract<EntryState, { state: 'ready' }> & { summary: Plugin })
  | (Extract<EntryState, { state: 'refused' }> & {
      /** Its refused folder, when a folder was what was refused, so it is not downloaded again. */
      folder?: { repository: string; path: string } | undefined;
    });

/** What a private sync that finished found. */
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

/**
 * A private marketplace's own plugins' folders of one repository at one commit, read with the
 * workspace's credential: each wanted path is `read.folders` at its index, or, for a read that
 * refused the whole repository, a folder refused in its words.
 */
export type PrivateContent = {
  repository: string;
  commit: string;
  paths: readonly string[];
  read: Extract<FoldersAnswer, { kind: 'read' | 'too-large' }>;
  readAt: string;
};

/** A marketplace a workspace adds. */
export type NewMarketplace = Omit<StoredMarketplace, 'listing'>;

/** A workspace's marketplace as it keeps it: a public one's listing is the catalog's. */
export type KeptMarketplace = NewMarketplace & { listing: Listing | null };

/**
 * What a workspace keeps, every method for that workspace alone: the marketplaces it added, the
 * plugins it installed, and a private marketplace's listing and files. A failure never carries a
 * file's text in its message.
 */
export type PluginStore = {
  /** In the order they were added, a private one with its listing. */
  marketplaces(workspaceId: string): Promise<KeptMarketplace[]>;
  /**
   * Adds a marketplace, with its listing when it is private: `exists` when the workspace added the
   * repository already, whatever its letters' case.
   */
  insertMarketplace(
    added: NewMarketplace,
    privateListing: NewListing | null,
  ): Promise<'inserted' | 'exists'>;
  /** Removes a marketplace, unless a plugin of it is installed. */
  removeMarketplace(
    workspaceId: string,
    marketplaceId: string,
  ): Promise<'removed' | 'not_found' | 'in_use'>;
  /** In their names' order. */
  installs(workspaceId: string): Promise<PluginInstall[]>;
  /**
   * In one transaction, the installs, and, for a private marketplace, while its listing is still at
   * `commit` (held for it): `already_installed` when the first is installed already, `changed` when
   * one it needs is, or the listing moved. Nothing is written unless all of it is.
   */
  insertInstalls(
    installs: readonly PluginInstall[],
    privateListing: { key: PrivateKey; commit: string } | null,
  ): Promise<'inserted' | 'already_installed' | 'changed'>;
  /**
   * In one transaction: moves an install to other stored files, and adds the installs it newly
   * needs. `changed`, and nothing written, when it is not at `fromCommit` any more, or for what
   * `insertInstalls` answers so.
   */
  replaceInstall(
    updated: PluginInstall,
    added: readonly PluginInstall[],
    at: { fromCommit: string; privateListing: { key: PrivateKey; commit: string } | null },
  ): Promise<'replaced' | 'changed'>;
  removeInstall(workspaceId: string, installId: string): Promise<'removed' | 'not_found'>;

  /** A private listing's entries' summaries, by name. */
  privateSummaries(key: PrivateKey, names: readonly string[]): Promise<Map<string, Plugin>>;
  /** A private plugin's stored files, or null when none are stored. */
  privateFiles(workspaceId: string, key: ContentKey): Promise<PluginFiles | null>;
  /** A private listing, with the repository it is of. */
  privateListing(key: PrivateKey): Promise<PrivateListingOf | null>;
  /**
   * Marks a private listing's sync started: `busy` while another runs (one started after
   * `cutOff`, not ended).
   */
  startSync(key: PrivateKey, at: { now: string; cutOff: string }): Promise<'started' | 'busy' | 'missing'>;
  saveSync(key: PrivateKey, synced: SyncedListing): Promise<'saved' | 'missing'>;
  saveSyncFailed(key: PrivateKey, failure: { problem: string; nextSyncAt: string }): Promise<void>;
  /** Which of these private folders are stored, by `contentKeyOf`, and what each is. */
  contentsKnown(workspaceId: string, keys: readonly ContentKey[]): Promise<Map<string, StoredContent>>;
  keepContent(workspaceId: string, content: PrivateContent): Promise<void>;
  /** Drops the workspace's private folders no entry and no install of it leads to. How many. */
  dropUnused(workspaceId: string): Promise<number>;
  /** Private listings whose next sync is due, every workspace's, the most overdue first. */
  due(now: string, cutOff: string, limit: number): Promise<PrivateKey[]>;
  /** A workspace's private marketplaces of a repository, by its id on GitHub, with their refs. */
  privateMarketplacesOf(
    workspaceId: string,
    repositoryId: number,
  ): Promise<Array<{ marketplaceId: string; ref: string | null }>>;
};

/** A plugin's stored folder, as one key. */
export const contentKeyOf = (key: ContentKey): string =>
  `${key.repository.toLowerCase()} ${key.commit} ${key.path}`;

/**
 * A plugin installed for a workspace, with its stored files and the marketplace's entry it was
 * approved with, for the code that hands its skills to an agent run. Every text is untrusted: it
 * was written in someone else's repository.
 */
export type InstalledPlugin = {
  installId: string;
  /**
   * The name its marketplace's entry lists it under, which routes and installs use. The plugin's
   * own manifest may give another (`plugin.name`); a page shows `plugin.displayName` when it has one.
   */
  name: string;
  /** Its marketplace's own name, as the marketplace's file gives it. */
  marketplace: string;
  /** The GitHub repository its files came from, `owner/name`, and the commit they are of. */
  repository: string;
  commit: string;
  /** Its folder in that repository, `` for the root. */
  path: string;
  /** What factory-spec's `readPlugin` read of it, with `entry`, as it was approved. */
  plugin: Plugin;
  /**
   * Its marketplace's entry as it was approved, the author's own fields included: internal, never
   * answered or logged. A later sync that changes the entry changes nothing of an install.
   */
  entry: MarketplaceEntry;
  /** Its files, by their paths inside the plugin: the texts, and the paths of what is not text. */
  files: PluginFiles;
};

/**
 * Every plugin installed for a workspace, with its stored files and approved entry, in their
 * names' order. It asks GitHub nothing and reads no other workspace's.
 */
export type InstalledPluginFiles = (workspaceId: string) => Promise<InstalledPlugin[]>;
