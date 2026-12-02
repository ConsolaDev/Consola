// What the plugins' use cases need from the world outside (CON-268): GitHub repositories to read
// (`adapters/github`), and the marketplaces and installs a workspace keeps
// (`adapters/persistence/plugins.ts`).

import type { Plugin, PluginFiles } from '@consola/factory-spec';
import type { PluginInstall, StoredMarketplace, MarketplaceReadNow } from '../domain/plugins.js';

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
 * A limit for reading GitHub was reached: GitHub's own (`github`), or the reads a workspace's
 * members may make a minute (`workspace`). `resetsAt` is when it resets, or null when GitHub did not
 * say. Nothing is asked again until then.
 */
export type RateLimited = {
  kind: 'rate-limited';
  resetsAt: string | null;
  by: 'github' | 'workspace';
};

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

/** An install with the files it keeps. */
export type InstallWithFiles = { install: PluginInstall; files: PluginFiles };

/**
 * The marketplaces a workspace added and the plugins installed for it. Every method is scoped to a
 * workspace. A failure never carries a file's text in its message.
 */
export type PluginStore = {
  /** In the order they were added. */
  marketplaces(workspaceId: string): Promise<StoredMarketplace[]>;
  /** `exists` when the workspace added the repository already, whatever its letters' case. */
  insertMarketplace(marketplace: StoredMarketplace): Promise<'inserted' | 'exists'>;
  /** Writes what a read found. A rename to a repository added already keeps the name it had. */
  saveMarketplaceRead(
    workspaceId: string,
    marketplaceId: string,
    read: MarketplaceReadNow,
  ): Promise<'saved' | 'not_found'>;
  /** Removes the marketplace, unless a plugin of it is installed. */
  removeMarketplace(
    workspaceId: string,
    marketplaceId: string,
  ): Promise<'removed' | 'not_found' | 'in_use'>;
  /** In their names' order. */
  installs(workspaceId: string): Promise<PluginInstall[]>;
  /**
   * In one transaction, with their files: the plugin, and the plugins it needs, as they were
   * approved. Nothing is written unless all of it is: `already_installed` when the plugin is, and
   * `changed` when one it needs is, or the marketplace is not at `marketplaceCommit` any more or
   * is gone.
   */
  insertInstalls(
    plugin: InstallWithFiles,
    needed: readonly InstallWithFiles[],
    marketplaceCommit: string,
  ): Promise<'inserted' | 'already_installed' | 'changed'>;
  /**
   * In one transaction: replaces an install and its files, and adds the plugins it newly needs.
   * Nothing is written, and the answer is `changed`, when the install is not at commit `from` any
   * more or is gone, or for what `insertInstalls` answers so.
   */
  replaceInstall(
    plugin: InstallWithFiles,
    needed: readonly InstallWithFiles[],
    at: { from: string; marketplaceCommit: string },
  ): Promise<'replaced' | 'changed'>;
  removeInstall(workspaceId: string, installId: string): Promise<'removed' | 'not_found'>;
  filesOf(workspaceId: string, installId: string): Promise<PluginFiles>;
  /** Every install's files, by the install's id. */
  allFiles(workspaceId: string): Promise<Map<string, PluginFiles>>;
};

/**
 * A plugin installed for a workspace, with the files kept of it when it was installed or last
 * updated, for the code that hands its skills to an agent run. Every text is untrusted: it was
 * written in someone else's repository.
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
  /** What factory-spec's `readPlugin` read of it. */
  plugin: Plugin;
  /** Its files, by their paths inside the plugin: the texts, and the paths of what is not text. */
  files: PluginFiles;
};

/**
 * Every plugin installed for a workspace, with its kept files, in their names' order. It asks
 * GitHub nothing and reads no other workspace's.
 */
export type InstalledPluginFiles = (workspaceId: string) => Promise<InstalledPlugin[]>;
