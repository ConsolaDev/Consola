// What the plugins' use cases answer (CON-268), as the routes send it. Every text of a plugin or a
// source in one is untrusted: it was written in someone else's repository.

import type { PluginCarried } from '@consola/factory-spec';
import type { Caller } from '../domain/caller.js';
import type { CarriedChanges, GivenState, SourceKind } from '../domain/plugins.js';

/** Something that could not be read, where (a path inside the repository or plugin), and why. */
export type Problem = { path: string; message: string };

export type PluginCounts = {
  skills: number;
  mcpServers: number;
  agents: number;
  commands: number;
  hooks: number;
};

export type PluginSummary = {
  installId: string;
  name: string;
  title: string;
  description: string;
  version?: string;
  sourceId: string;
  repository: string;
  commit: string;
  installedAt: string;
  installedBy: string;
  updateAvailable: string | null;
  counts: PluginCounts;
  problems: number;
};

/** Where a plugin's files are, as its source's list says. */
export type PlaceView =
  | { kind: 'path'; path: string }
  | { kind: 'github'; repository: string; path?: string; ref?: string; sha?: string }
  | { kind: 'unsupported'; message: string };

export type PluginSourceView = {
  sourceId: string;
  kind: SourceKind;
  repository: string;
  ref?: string;
  /** The folder a link names. */
  path?: string;
  title: string;
  description: string;
  pluginCount: number;
  /** Of a private source, how many of them a sync has read. */
  readCount: number | null;
  problems: Problem[];
  syncState: 'ok' | 'syncing' | 'failed';
  /** Its last sync did not finish only for a limit: nothing went wrong, and it goes on by itself. */
  syncWaiting: boolean;
  syncedAt: string | null;
  syncProblem: string | null;
  nextSyncAt: string | null;
};

/** A plugin a source lists, with what is inside it as far as it is known. */
export type AvailablePlugin = {
  sourceId: string;
  name: string;
  title: string;
  description: string;
  version?: string;
  category?: string;
  keywords: string[];
  author?: string;
  place: PlaceView;
  installId: string | null;
  state: 'ready' | 'refused' | 'not_read';
  commit: string | null;
  problem: string | null;
  /** Null until it is stored, and where the person may not see inside. */
  counts: PluginCounts | null;
  /** The https hosts of its remote MCP servers: none where `counts` is null. */
  serverHosts: string[];
};

export type PluginSourceDetail = {
  canManage: boolean;
  source: PluginSourceView;
  plugins: AvailablePlugin[];
};

/** How the reading of one plugin, with what it needs, stands. */
export type PluginReading = {
  state: 'ready' | 'refused' | 'reading' | 'waiting' | 'failed';
  problem: string | null;
  resumesAt: string | null;
};

export type AvailablePlugins = { plugins: AvailablePlugin[] };

type SkillFacts = { name: string; description: string; path: string; personOnly: boolean };
type PartFacts = { name: string; description: string; path: string };
type McpFacts = {
  name: string;
  transport: 'http' | 'sse' | 'stdio' | 'incomplete';
  url?: string;
  headers: Record<string, string>;
  command?: string;
  args: string[];
  needs: string[];
  connectable: boolean;
};
type HookFacts = { event: string; matcher?: string; type: string; command?: string };

/** Where a row came from: the install, and its plugin's and source's titles. */
type From = { installId: string; plugin: string; source: string };

export type PluginComponents = {
  skills: Array<From & SkillFacts>;
  mcpServers: Array<From & McpFacts>;
};

export type PluginsView = {
  canManage: boolean;
  gitHub: 'connected' | 'not_connected' | 'not_configured';
  sources: PluginSourceView[];
  plugins: PluginSummary[];
  components: PluginComponents;
};

/** Everything a plugin brings, with the texts a person reads before and after installing it. */
export type PluginParts = {
  skills: Array<SkillFacts & { files: string[]; text: string }>;
  mcpServers: McpFacts[];
  agents: Array<PartFacts & { model?: string; text: string }>;
  commands: Array<PartFacts & { text: string }>;
  hooks: HookFacts[];
  unused: string[];
};

export type DependencyView = {
  name: string;
  marketplace?: string;
  status: 'installed' | 'available' | 'missing';
  installId: string | null;
};

type About = { author?: string; homepage?: string; license?: string; keywords: string[] };

/** An installed plugin, named for a page: its install and its title. */
export type NamedInstall = { installId: string; title: string };

export type PluginDetail = PluginSummary &
  About &
  PluginParts & {
    canManage: boolean;
    source: string;
    path: string;
    listRepository: string;
    uncheckedCommit: string | null;
    /** Whether agents are given it. */
    given: GivenState;
    /** Why agents are given none of it, in words, or null. */
    notGiven: string | null;
    dependencies: DependencyView[];
    neededBy: NamedInstall[];
    problemList: Problem[];
  };

/** A plugin as its repository holds it at one commit, before it is installed. */
export type PreviewedPlugin = About &
  PluginParts & {
    name: string;
    title: string;
    description: string;
    version?: string;
    /** The plugin that needs it, or null for the one asked about. */
    neededBy: string | null;
    repository: string;
    path: string;
    visibility: 'public' | 'private';
    commit: string;
    /** In words, when its files are from another repository than its source's. */
    uncheckedCommit: string | null;
    dependencies: DependencyView[];
    counts: PluginCounts;
    /** Exactly what agents would be given of it, whose digest an approval names. */
    carried: PluginCarried;
    problems: Problem[];
  };

/** A plugin another needs that cannot be installed with it, and why. */
export type MissingPlugin = { name: string; neededBy: string; message: string };

type Previewed = {
  sourceId: string;
  source: string;
  /** The repository whose list of plugins is trusted. */
  listRepository: string;
  /** The commit the source's list is of: an approval names it too. */
  listCommit: string;
  canManage: boolean;
  name: string;
  title: string;
  /** The plugin, then each plugin that would be installed with it. */
  plugins: PreviewedPlugin[];
  missing: MissingPlugin[];
};

export type PluginPreview = Previewed & {
  installId: string | null;
  installedCommit: string | null;
};

/** A part of a plugin, named. A hook has no name, so its event, with what it matches and runs. */
export type PartName = {
  kind: 'skill' | 'mcpServer' | 'agent' | 'command' | 'hook';
  name: string;
};

export type PluginUpdatePreview = Previewed & {
  installId: string;
  from: string;
  to: string;
  changes: { added: PartName[]; removed: PartName[]; changed: PartName[]; carried: CarriedChanges };
};

/** Exactly what a person saw in a preview, and approves. */
export type PluginApproval = {
  listCommit: string;
  /** Each plugin the preview named, with its commit and the digest of its `carried`. */
  plugins: Record<string, { commit: string; digest: string }>;
};

type NotAllowed = { kind: 'not-allowed' };
type SourceNotFound = { kind: 'source-not-found' };
type PluginNotFound = { kind: 'plugin-not-found' };
/** None of that name, or a private one the workspace's GitHub connection does not cover. */
type RepositoryNotFound = { kind: 'repository-not-found' };
/** GitHub did not answer. */
type RepositoryUnavailable = { kind: 'repository-unavailable' };
/** A limit on reading GitHub was reached. */
type GitHubLimited = { kind: 'github-limited'; message: string; resetsAt: string | null };
/** Its files, or those of a plugin it needs, are not stored yet. */
type NotRead = { kind: 'not-read' };
type InvalidSource = { kind: 'invalid-source'; problems: Problem[] };
type InvalidPlugin = { kind: 'invalid-plugin'; problems: Problem[] };
/** What would be installed is not exactly what was approved. Nothing was written. */
type Moved = { kind: 'moved' };

export type LinkAnswer =
  | { kind: 'found'; detail: PluginSourceDetail }
  | NotAllowed
  | InvalidSource
  | RepositoryNotFound
  | RepositoryUnavailable
  | GitHubLimited;

export type SyncSourceAnswer =
  | { kind: 'synced'; source: PluginSourceView }
  | NotAllowed
  | SourceNotFound
  | InvalidSource
  | RepositoryNotFound
  | RepositoryUnavailable
  | GitHubLimited;

export type RemoveSourceAnswer =
  | { kind: 'removed' }
  | NotAllowed
  | SourceNotFound
  | { kind: 'in-use'; plugins: NamedInstall[] };

export type ReadAnswer =
  | { kind: 'read'; reading: PluginReading }
  | NotAllowed
  | SourceNotFound
  | PluginNotFound;

export type PreviewAnswer =
  | { kind: 'read'; preview: PluginPreview }
  | NotAllowed
  | SourceNotFound
  | PluginNotFound
  | InvalidPlugin
  | NotRead;

export type InstallAnswer =
  | { kind: 'installed'; installed: PluginSummary[]; missing: MissingPlugin[] }
  | NotAllowed
  | SourceNotFound
  | PluginNotFound
  | InvalidPlugin
  | Moved
  | { kind: 'already-installed' }
  | NotRead;

export type UpdatePreviewAnswer =
  | { kind: 'read'; preview: PluginUpdatePreview }
  | NotAllowed
  | PluginNotFound
  | InvalidPlugin
  | { kind: 'unlisted' }
  | NotRead;

export type UpdateAnswer =
  | {
      kind: 'updated';
      updated: PluginSummary[];
      added: PluginSummary[];
      missing: MissingPlugin[];
    }
  | NotAllowed
  | PluginNotFound
  | InvalidPlugin
  | Moved
  | { kind: 'unlisted' }
  | NotRead;

export type RemovePluginAnswer =
  | { kind: 'removed' }
  | NotAllowed
  | PluginNotFound
  | { kind: 'needed'; plugins: NamedInstall[] };

/** The plugins' use cases, as the routes call them. */
export type Plugins = {
  list(caller: Caller): Promise<PluginsView>;
  /** Every plugin of the kept lists and the workspace's private sources, installed or not. */
  available(caller: Caller): Promise<AvailablePlugins>;
  /** The plugins a GitHub link leads to. */
  lookUpLink(caller: Caller, link: string): Promise<LinkAnswer>;
  source(
    caller: Caller,
    sourceId: string,
  ): Promise<{ kind: 'found'; detail: PluginSourceDetail } | SourceNotFound>;
  syncSource(caller: Caller, sourceId: string): Promise<SyncSourceAnswer>;
  removeSource(caller: Caller, sourceId: string): Promise<RemoveSourceAnswer>;
  /** Reads a plugin someone opened, and what it needs, unless what is stored is right still. */
  read(caller: Caller, sourceId: string, name: string): Promise<ReadAnswer>;
  preview(caller: Caller, sourceId: string, name: string): Promise<PreviewAnswer>;
  install(
    caller: Caller,
    sourceId: string,
    name: string,
    approved: PluginApproval,
  ): Promise<InstallAnswer>;
  plugin(
    caller: Caller,
    installId: string,
  ): Promise<{ kind: 'found'; plugin: PluginDetail } | PluginNotFound>;
  previewUpdate(caller: Caller, installId: string): Promise<UpdatePreviewAnswer>;
  update(caller: Caller, installId: string, approved: PluginApproval): Promise<UpdateAnswer>;
  remove(caller: Caller, installId: string): Promise<RemovePluginAnswer>;
};
