import type { AgentServer } from '../agents';
import type { PluginSkillEntry, TeamSkillsFromPlugin } from '../team/types';

/*
 * Agent plugins, in Claude Code's format: a marketplace lists plugins
 * (`.claude-plugin/marketplace.json`), and a plugin is a folder of skills, commands, subagents, MCP
 * servers and hooks (`.claude-plugin/plugin.json`). These are what Consola reads of either. Reading
 * does no I/O: texts come in, and problems come back as words, never as throws.
 */

/** Something that could not be read, where (a path inside the repository or plugin), and why. */
export type PluginProblem = { path: string; message: string };

/** Where a marketplace's entry says its plugin is. */
export type PluginSource =
  /** A folder of the marketplace's own repository, relative to its root (`plugins/review`; `` for the root). */
  | { kind: 'path'; path: string }
  /** A GitHub repository, or a folder of one. `sha` (40 hex) wins over `ref`; neither follows the default branch. */
  | { kind: 'github'; repository: string; path?: string; ref?: string; sha?: string }
  /** A source Consola cannot fetch (npm, an archive, a command, another git host), and why in words. */
  | { kind: 'unsupported'; message: string };

/** One plugin a marketplace lists. */
export type MarketplaceEntry = {
  name: string;
  displayName?: string;
  description: string;
  version?: string;
  category?: string;
  keywords: string[];
  author?: string;
  homepage?: string;
  source: PluginSource;
  /** The entry's own manifest fields, as it wrote them: a plugin with no `plugin.json` is described by its entry. */
  manifest: Record<string, unknown>;
};

export type Marketplace = {
  name: string;
  description: string;
  owner?: string;
  /** In the order written, each name once. */
  plugins: MarketplaceEntry[];
};

/** A plugin this one needs, by name; `marketplace` when it says which. */
export type PluginDependency = { name: string; marketplace?: string };

export type PluginSkill = {
  name: string;
  description: string;
  /** Its folder inside the plugin (`skills/review`; `` when the plugin's root is the skill). */
  path: string;
  /** Only a person may run it (`disable-model-invocation: true`): never offered to an agent. */
  personOnly: boolean;
  /**
   * The folder's files, paths inside the plugin, sorted, `SKILL.md` included, without those of
   * another skill inside it.
   */
  files: string[];
};

export type PluginCommand = { name: string; description: string; path: string };

export type PluginAgent = {
  name: string;
  description: string;
  model?: string;
  path: string;
  /** Optional MCP servers declared in the subagent's frontmatter (never bypasses workspace grants). */
  mcpServers?: readonly AgentServer[];
  /** Optional skill names declared in the subagent's frontmatter. */
  skills?: readonly string[];
};

export type PluginMcpServer = {
  name: string;
  /** `incomplete`: the plugin names a server without saying how to reach it. */
  transport: 'http' | 'sse' | 'stdio' | 'incomplete';
  url?: string;
  /** Header names and their values as written, placeholders unfilled. A literal credential is dropped, with a problem. */
  headers: Record<string, string>;
  command?: string;
  args: string[];
  /** The placeholder names (`${NAME}`) a person has to fill, sorted, each once. */
  needs: string[];
};

export type PluginHook = {
  event: string;
  matcher?: string;
  /** `command`, `http`, `prompt`… as written. */
  type: string;
  /** What it runs, for a person to read. Consola runs no plugin hook. */
  command?: string;
};

/** A plugin's folder as it was read: its texts, and the paths of what is not text. */
export type PluginFiles = {
  texts: ReadonlyArray<{ path: string; content: string }>;
  binaries: readonly string[];
};

/** A declared plugin subagent carried into an agent run, with `${CLAUDE_PLUGIN_ROOT}` expanded. */
export type CarriedAgent = {
  name: string;
  description: string;
  model?: string;
  /** Its Markdown file's path in the plugin. */
  path: string;
  /** Its Markdown body (frontmatter stripped), placeholders filled in. */
  instructions: string;
  mcpServers?: readonly AgentServer[];
  skills?: readonly string[];
};

/** What a run gets of a plugin: the one object its plan reads of it (`pluginForRun`). */
export type PluginForRun = TeamSkillsFromPlugin & {
  /** The GitHub repository its files came from, `owner/name`, which the catalogue names. */
  repository: string;
  /** The repository of the marketplace that lists it, whose list an admin trusted. */
  marketplace: string;
  /** Why agents get none of it, when it has skills or subagents for them, in words. */
  refused: string | null;
  /** The plugin's declared subagents carried as structured definitions (defaults to `[]` when omitted). */
  agents?: readonly CarriedAgent[];
};

/** A file an agent run carries of a plugin. */
export type CarriedFile = {
  /** Its path in the plugin. */
  path: string;
  /** Of its text, as UTF-8, in lowercase hex. */
  sha256: string;
  characters: number;
  /** As a run gets it, its placeholders filled in. */
  text: string;
};

/** A skill offered to agents, its `SKILL.md`'s path in the plugin, with the files of its folder. */
export type CarriedSkill = PluginSkillEntry & { files: CarriedFile[] };

/** What a run gets of a plugin, as a person is shown it before they approve it (`forRunShown`). */
export type PluginCarried = {
  /** Of everything a run gets of it (`forRunDigest`): what an admin approves. */
  digest: string;
  skills: CarriedSkill[];
  /** The files of no skill's folder, which every skill may read. Sorted by path, as each skill's. */
  shared: CarriedFile[];
  /** The plugin's declared subagents offered to runs, sorted by path. */
  agents: CarriedAgent[];
  characters: number;
  /** Why agents get none of it, when it has skills or subagents for them, in words. */
  refused: string | null;
};

export type Plugin = {
  name: string;
  displayName?: string;
  description: string;
  version?: string;
  author?: string;
  homepage?: string;
  license?: string;
  keywords: string[];
  dependencies: PluginDependency[];
  skills: PluginSkill[];
  commands: PluginCommand[];
  agents: PluginAgent[];
  mcpServers: PluginMcpServer[];
  hooks: PluginHook[];
  /** Other parts it holds that Consola does not use (`lspServers`, `outputStyles`, `themes`, `monitors`, `bin`…). */
  unused: string[];
  problems: PluginProblem[];
};

export type MarketplaceRead =
  | { ok: true; marketplace: Marketplace; problems: PluginProblem[] }
  | { ok: false; problems: PluginProblem[] };

export type PluginRead = { ok: true; plugin: Plugin } | { ok: false; problems: PluginProblem[] };
