// What the plugins' use cases answer (CON-268), as the routes send it. Every text of a plugin or a
// marketplace in one is untrusted: it was written in someone else's repository.

import type { PluginCarried } from '@consola/factory-spec';
import type { Caller } from '../domain/caller.js';
import type { CarriedChanges, GivenState } from '../domain/plugins.js';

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
  marketplaceId: string;
  repository: string;
  commit: string;
  installedAt: string;
  installedBy: string;
  updateAvailable: string | null;
  counts: PluginCounts;
  problems: number;
};

export type MarketplaceView = {
  marketplaceId: string;
  repository: string;
  ref?: string;
  title: string;
  description: string;
  visibility: 'public' | 'private';
  commit: string;
  readAt: string;
  pluginCount: number;
  /** How many of them a sync has read: the rest are pending. */
  readCount: number;
  problems: Problem[];
  syncState: 'ok' | 'syncing' | 'failed';
  /** Its last sync did not finish only for a limit: nothing went wrong, and it goes on by itself. */
  syncWaiting: boolean;
  syncedAt: string | null;
  syncedCommit: string | null;
  syncProblem: string | null;
  nextSyncAt: string | null;
};

export type MarketplaceEntryView = {
  name: string;
  title: string;
  description: string;
  version?: string;
  category?: string;
  keywords: string[];
  author?: string;
  homepage?: string;
  source:
    | { kind: 'path'; path: string }
    | { kind: 'github'; repository: string; path?: string; ref?: string; sha?: string }
    | { kind: 'unsupported'; message: string };
  installId: string | null;
  state: 'ready' | 'refused' | 'pending';
  commit: string | null;
  problem: string | null;
};

export type MarketplaceDetail = MarketplaceView & {
  canManage: boolean;
  owner?: string;
  entries: MarketplaceEntryView[];
};

/** A plugin a marketplace of the workspace lists, with what is inside it as far as it is known. */
export type AvailablePlugin = Omit<MarketplaceEntryView, 'homepage'> & {
  marketplaceId: string;
  /** Null until a sync stored it, and where the person may not see inside. */
  counts: PluginCounts | null;
  /** The https hosts of its remote MCP servers: none where `counts` is null. */
  serverHosts: string[];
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

/** Where a row came from: the install, and its plugin's and marketplace's titles. */
type From = { installId: string; plugin: string; marketplace: string };

export type PluginComponents = {
  skills: Array<From & SkillFacts>;
  mcpServers: Array<From & McpFacts>;
  agents: Array<From & PartFacts & { model?: string }>;
  commands: Array<From & PartFacts>;
  hooks: Array<From & HookFacts>;
};

export type PluginsView = {
  canManage: boolean;
  gitHub: 'connected' | 'not_connected' | 'not_configured';
  marketplaces: MarketplaceView[];
  suggested: Array<{ repository: string; title: string; description: string }>;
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
    marketplace: string;
    path: string;
    marketplaceRepository: string;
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
    /** In words, when its files are from another repository than its marketplace's. */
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
  marketplaceId: string;
  marketplace: string;
  /** The repository whose list of plugins is trusted. */
  marketplaceRepository: string;
  /** The marketplace's commit its entries are of: an approval names it too. */
  marketplaceCommit: string;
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
  marketplaceCommit: string;
  /** Each plugin the preview named, with its commit and the digest of its `carried`. */
  plugins: Record<string, { commit: string; digest: string }>;
};

type NotAllowed = { kind: 'not-allowed' };
type MarketplaceNotFound = { kind: 'marketplace-not-found' };
type PluginNotFound = { kind: 'plugin-not-found' };
/** None of that name, or a private one the workspace's GitHub connection does not cover. */
type RepositoryNotFound = { kind: 'repository-not-found' };
/** GitHub did not answer, or refused to for now, its rate limit included. */
type RepositoryUnavailable = { kind: 'repository-unavailable' };
/** No sync of its marketplace has stored the plugin yet. */
type NotSynced = { kind: 'not-synced' };
type InvalidMarketplace = { kind: 'invalid-marketplace'; problems: Problem[] };
type InvalidPlugin = { kind: 'invalid-plugin'; problems: Problem[] };
/** What would be installed is not exactly what was approved. Nothing was written. */
type Moved = { kind: 'moved' };

export type AddMarketplaceAnswer =
  | { kind: 'added'; marketplace: MarketplaceView }
  | NotAllowed
  | InvalidMarketplace
  | { kind: 'exists' }
  | RepositoryNotFound
  | RepositoryUnavailable;

export type RefreshMarketplaceAnswer =
  | { kind: 'refreshed'; marketplace: MarketplaceDetail }
  | NotAllowed
  | MarketplaceNotFound
  | InvalidMarketplace
  | RepositoryNotFound
  | RepositoryUnavailable;

export type RemoveMarketplaceAnswer =
  | { kind: 'removed' }
  | NotAllowed
  | MarketplaceNotFound
  | { kind: 'in-use'; plugins: NamedInstall[] };

export type PreviewAnswer =
  | { kind: 'read'; preview: PluginPreview }
  | NotAllowed
  | MarketplaceNotFound
  | PluginNotFound
  | InvalidPlugin
  | NotSynced;

export type InstallAnswer =
  | { kind: 'installed'; installed: PluginSummary[]; missing: MissingPlugin[] }
  | NotAllowed
  | MarketplaceNotFound
  | PluginNotFound
  | InvalidPlugin
  | Moved
  | { kind: 'already-installed' }
  | NotSynced;

export type UpdatePreviewAnswer =
  | { kind: 'read'; preview: PluginUpdatePreview }
  | NotAllowed
  | PluginNotFound
  | InvalidPlugin
  | { kind: 'unlisted' }
  | NotSynced;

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
  | NotSynced;

export type RemovePluginAnswer =
  | { kind: 'removed' }
  | NotAllowed
  | PluginNotFound
  | { kind: 'needed'; plugins: NamedInstall[] };

/** The plugins' use cases, as the routes call them. */
export type Plugins = {
  list(caller: Caller): Promise<PluginsView>;
  /** Every plugin the workspace's marketplaces list, installed or not. */
  available(caller: Caller): Promise<AvailablePlugins>;
  addMarketplace(
    caller: Caller,
    asked: { repository: string; ref?: string | undefined },
  ): Promise<AddMarketplaceAnswer>;
  marketplace(
    caller: Caller,
    marketplaceId: string,
  ): Promise<{ kind: 'found'; marketplace: MarketplaceDetail } | MarketplaceNotFound>;
  refreshMarketplace(caller: Caller, marketplaceId: string): Promise<RefreshMarketplaceAnswer>;
  removeMarketplace(caller: Caller, marketplaceId: string): Promise<RemoveMarketplaceAnswer>;
  preview(caller: Caller, marketplaceId: string, name: string): Promise<PreviewAnswer>;
  install(
    caller: Caller,
    marketplaceId: string,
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
