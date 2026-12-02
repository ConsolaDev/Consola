import type { components } from './apiContract';
import { suggestMcpName } from './mcpConnections';
import type { McpConnection, McpDraft } from './mcpConnections';
import {
  COMMANDS_SECTION_ID,
  HOOKS_SECTION_ID,
  SKILLS_SECTION_ID,
  SUBAGENTS_SECTION_ID,
} from './pluginsRoute';
import type { Refusal } from './refusal';

/**
 * Agent plugins as the web app sees them (CON-268): the marketplaces an owner or admin added, the
 * plugins installed from them for the whole workspace, and what those plugins bring: skills, MCP
 * servers, subagents, commands and hooks, each in a page of its own under Customize. The API is the
 * authority on every rule here. Every name and text of a plugin is someone else's: it is shown as
 * text, on one line where it names something (`oneLine`), and never run.
 */

type Schemas = components['schemas'];

export type PluginsView = Schemas['PluginsView'];
export type PluginSummary = Schemas['PluginSummary'];
export type PluginCounts = Schemas['PluginCounts'];
export type PluginProblem = Schemas['PluginProblem'];
export type MarketplaceView = Schemas['MarketplaceView'];
export type MarketplaceDetail = Schemas['MarketplaceDetail'];
export type MarketplaceEntry = Schemas['MarketplaceEntryView'];
export type SuggestedMarketplace = Schemas['SuggestedMarketplace'];
export type PluginPreview = Schemas['PluginPreview'];
export type PluginDetail = Schemas['PluginDetail'];
export type PluginInstalled = Schemas['PluginInstalled'];
export type PluginDependency = Schemas['PluginDependencyView'];
export type SkillRow = Schemas['PluginSkillRow'];
export type AgentRow = Schemas['PluginAgentRow'];
export type CommandRow = Schemas['PluginCommandRow'];
export type McpRow = Schemas['PluginMcpRow'];
export type HookRow = Schemas['PluginHookRow'];
export type SkillPart = Schemas['PluginSkillPart'];
export type AgentPart = Schemas['PluginAgentPart'];
export type CommandPart = Schemas['PluginCommandPart'];
export type McpPart = Schemas['PluginMcpPart'];
export type HookPart = Schemas['PluginHookPart'];

/** Whether a private repository can be read: the workspace's GitHub connection. */
export type GitHubStanding = PluginsView['gitHub'];

/** A plugin as an answer names one that stands in the way. */
export type NamedPlugin = { installId: string; title: string };

/** Every way a call for plugins comes to nothing but the caller's refusals. */
export type PluginFailure =
  | Refusal
  | { kind: 'not-allowed' }
  | { kind: 'marketplace-not-found' }
  | { kind: 'plugin-not-found' }
  /** No repository of that name the workspace can read: none, or a private one out of reach. */
  | { kind: 'repository-not-found' }
  /** GitHub did not answer. */
  | { kind: 'repository-unavailable' }
  | { kind: 'marketplace-exists' }
  | { kind: 'invalid-marketplace'; problems: PluginProblem[] }
  | { kind: 'invalid-plugin'; problems: PluginProblem[] }
  /** The plugin is at another commit than the one the person saw. */
  | { kind: 'plugin-moved' }
  | { kind: 'already-installed' }
  /** Its marketplace no longer lists it. */
  | { kind: 'plugin-unlisted' }
  | { kind: 'marketplace-in-use'; plugins: NamedPlugin[] }
  | { kind: 'plugin-needed'; plugins: NamedPlugin[] };

// What a plugin brings.

/** The kinds of thing a plugin brings, in the order every page lists them. */
export const PLUGIN_PARTS = ['skills', 'mcpServers', 'agents', 'commands', 'hooks'] as const;

export type PluginPart = (typeof PLUGIN_PARTS)[number];

/** The pages that list one kind of part across every plugin, by the section's id. */
export const PART_SECTIONS = {
  skills: SKILLS_SECTION_ID,
  agents: SUBAGENTS_SECTION_ID,
  commands: COMMANDS_SECTION_ID,
  hooks: HOOKS_SECTION_ID,
} as const;

/** The parts whose rows open on a text: a skill's `SKILL.md`, an agent's or a command's file. */
export type TextPart = 'skills' | 'agents' | 'commands';

/** What a plugin brings, as an installed one and a preview both answer it. */
export type PluginPartsHeld = Pick<
  PluginPreview,
  'skills' | 'mcpServers' | 'agents' | 'commands' | 'hooks'
>;

/** Whether it brings nothing Consola reads at all. */
export function bringsNothing(counts: PluginCounts): boolean {
  return PLUGIN_PARTS.every((part) => counts[part] === 0);
}

/** How many of each kind are held. */
export function countsOf(held: PluginPartsHeld): PluginCounts {
  return {
    skills: held.skills.length,
    mcpServers: held.mcpServers.length,
    agents: held.agents.length,
    commands: held.commands.length,
    hooks: held.hooks.length,
  };
}

/** What a plugin brings that does nothing in Consola yet. */
export type NotUsedYet = {
  /** Skills only a person may run, which no agent is offered. */
  personOnly: number;
  /** MCP servers that run as a command, which the cloud cannot start. */
  stdio: number;
  agents: number;
  commands: number;
  hooks: number;
};

export function notUsedYet(held: PluginPartsHeld): NotUsedYet {
  return {
    personOnly: held.skills.filter((skill) => skill.personOnly).length,
    stdio: held.mcpServers.filter((server) => server.transport === 'stdio').length,
    agents: held.agents.length,
    commands: held.commands.length,
    hooks: held.hooks.length,
  };
}

// Text that is someone else's.

/** How long a name may be on a line, and a description. */
export const NAME_SHOWN_MAX = 120;
export const DESCRIPTION_SHOWN_MAX = 600;

/**
 * Characters that draw nothing, or reorder what is drawn around them: controls, the invisible ones
 * (zero-width, the byte-order mark) and the bidirectional marks, embeddings and isolates.
 */
const UNSEEN = /[\p{Cc}\p{Cf}]/gu;

/**
 * A text of someone else's on one line: its line breaks and runs of space are one space, nothing in
 * it is invisible or reorders the page, and it is cut to `max` characters.
 */
export function oneLine(text: string, max = NAME_SHOWN_MAX): string {
  const line = text.replaceAll(/\s+/gu, ' ').replaceAll(UNSEEN, '').trim();
  const characters = Array.from(line);
  return characters.length <= max ? line : `${characters.slice(0, max - 1).join('').trimEnd()}…`;
}

/** A description on one line, cut to what a row can hold. */
export function describe(text: string): string {
  return oneLine(text, DESCRIPTION_SHOWN_MAX);
}

// Repositories and commits.

const OWNER = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const NAME = /^[\w.-]{1,100}$/;

/**
 * The repository a person typed or pasted, as `owner/name`: those two words, or an address of it
 * on GitHub (any page of it, or the one `git clone` takes). Null for anything else.
 */
export function repositoryOf(text: string): string | null {
  const typed = text.trim();
  const path = typed
    .replace(/^git@github\.com:/i, '')
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '');
  const fromAddress = path !== typed;
  const [owner, rest, ...more] = path.split(/[?#]/)[0]?.split('/') ?? [];
  if (owner === undefined || rest === undefined) return null;
  if (more.some((part) => part !== '') && !fromAddress) return null;
  const name = rest.replace(/\.git$/i, '');
  if (!OWNER.test(owner) || !NAME.test(name) || name === '.' || name === '..') return null;
  return `${owner}/${name}`;
}

const REF_MAX = 250;

/** What is wrong with a branch, tag or commit typed, or null: one left empty is the default branch. */
export function refProblem(ref: string): string | null {
  const typed = ref.trim();
  if (typed.length > REF_MAX) return `Use a name of at most ${REF_MAX} characters.`;
  if (/[\s\p{Cc}]/u.test(typed)) return 'A branch or tag has no spaces in its name.';
  return null;
}

/** What is wrong with the Add marketplace form, by field; empty when it can be sent. */
export type MarketplaceProblems = { repository?: string; ref?: string; form?: string };

export function checkMarketplace(draft: { repository: string; ref: string }): MarketplaceProblems {
  const problems: MarketplaceProblems = {};
  if (repositoryOf(draft.repository) === null) {
    problems.repository =
      'Enter a GitHub repository, like `sprocket/claude-code-marketplace`, or its address.';
  }
  const ref = refProblem(draft.ref);
  if (ref !== null) problems.ref = ref;
  return problems;
}

/** A commit as the page names it: its first seven digits. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/** A repository's page on GitHub, or null for a name that is not one. */
export function repositoryUrl(repository: string): string | null {
  return repositoryOf(repository) === repository ? `https://github.com/${repository}` : null;
}

/** A commit's page on GitHub, or null when the repository or the commit is not one. */
export function commitUrl(repository: string, commit: string): string | null {
  const url = repositoryUrl(repository);
  return url !== null && /^[0-9a-f]{40}$/i.test(commit) ? `${url}/commit/${commit}` : null;
}

/** Whether two names are the same repository's, which GitHub reads in any case. */
export function sameRepository(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** The suggested marketplaces the workspace has not added. */
export function suggestionsLeft(
  view: Pick<PluginsView, 'suggested' | 'marketplaces'>,
): SuggestedMarketplace[] {
  return view.suggested.filter(
    ({ repository }) =>
      !view.marketplaces.some((added) => sameRepository(added.repository, repository)),
  );
}

// Lists: their order, and what a search keeps.

const byText = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Rows of every plugin in one list: by name, then by the plugin they came from. */
export function sortRows<Row extends { name: string; plugin: string }>(
  rows: readonly Row[],
): Row[] {
  return [...rows].sort(
    (a, b) => byText.compare(a.name, b.name) || byText.compare(a.plugin, b.plugin),
  );
}

/** Hooks in one list: by their event, then by the plugin they came from. */
export function sortHooks<Row extends { event: string; plugin: string }>(
  rows: readonly Row[],
): Row[] {
  return [...rows].sort(
    (a, b) => byText.compare(a.event, b.event) || byText.compare(a.plugin, b.plugin),
  );
}

/** Installed plugins, by title. */
export function sortPlugins(plugins: readonly PluginSummary[]): PluginSummary[] {
  return [...plugins].sort((a, b) => byText.compare(a.title, b.title));
}

/** Whether every word searched for is somewhere in `texts`, in any case. */
export function matchesSearch(
  query: string,
  texts: ReadonlyArray<string | undefined>,
): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const held = texts.filter((text) => text !== undefined).join('\n').toLowerCase();
  return words.every((word) => held.includes(word));
}

/** The marketplace's entries a search keeps, in the marketplace's own order. */
export function searchEntries(
  entries: readonly MarketplaceEntry[],
  query: string,
): MarketplaceEntry[] {
  return entries.filter((entry) =>
    matchesSearch(query, [
      entry.name,
      entry.title,
      entry.description,
      entry.category,
      entry.author,
      ...entry.keywords,
    ]),
  );
}

/** A list with fewer rows than this is read at a glance, so it offers no search. */
export const SEARCH_FROM = 8;

/** How many of a marketplace's entries are drawn at first, and how many Show more adds. */
export const ENTRIES_SHOWN = 100;

/** What one entry offers: its install to open, to preview it, or why it cannot be installed. */
export type EntryState =
  | { kind: 'installed'; installId: string }
  | { kind: 'unsupported'; message: string }
  | { kind: 'offered' };

export function entryState(entry: Pick<MarketplaceEntry, 'installId' | 'source'>): EntryState {
  if (entry.installId !== null) return { kind: 'installed', installId: entry.installId };
  if (entry.source.kind === 'unsupported') {
    return { kind: 'unsupported', message: entry.source.message };
  }
  return { kind: 'offered' };
}

/** A row's own name among rows of every plugin: a plugin may bring two of one name. */
export function rowKey(row: { installId: string; path: string; name: string }): string {
  return `${row.installId}\n${row.path}\n${row.name}`;
}

/**
 * The text of a row, from its plugin as read: the skill, subagent or command at the same place.
 * Null when the plugin no longer has it (it was updated since the list was read).
 */
export function textOf(
  detail: Pick<PluginDetail, 'skills' | 'agents' | 'commands'>,
  part: TextPart,
  row: { path: string; name: string },
): { path: string; text: string } | null {
  const held: ReadonlyArray<{ path: string; name: string; text: string }> = detail[part];
  const found = held.find((item) => item.path === row.path && item.name === row.name);
  if (found === undefined) return null;
  return { path: textPath(part, found), text: found.text };
}

/** The file a row's text is in: a skill's is its folder's `SKILL.md`. */
export function textPath(part: TextPart, row: { path: string }): string {
  if (part !== 'skills') return row.path;
  return row.path === '' ? 'SKILL.md' : `${row.path}/SKILL.md`;
}

// MCP servers.

/** The connection that reaches a plugin's server already, by its address, or null. */
export function connectionOf(
  server: Pick<McpPart, 'url'>,
  connections: readonly McpConnection[] | null,
): McpConnection | null {
  const { url } = server;
  if (url === undefined || connections === null) return null;
  const wanted = addressOf(url);
  return connections.find((connection) => addressOf(connection.url) === wanted) ?? null;
}

/** An address to compare by: as a browser reads it, with no slash at its end. */
function addressOf(url: string): string {
  try {
    return new URL(url).href.replace(/\/$/, '');
  } catch {
    return url;
  }
}

/** Where a plugin's server stands: connected, one to connect, or why it cannot be. */
export type PluginServerState =
  | { kind: 'connected'; connection: McpConnection }
  | { kind: 'connectable' }
  | { kind: 'stdio' }
  | { kind: 'incomplete' }
  /** It has an address Consola cannot connect to: not `https`, or with a part left to fill in. */
  | { kind: 'address' };

export function pluginServerState(
  server: Pick<McpPart, 'url' | 'transport' | 'connectable'>,
  connections: readonly McpConnection[] | null,
): PluginServerState {
  const connection = connectionOf(server, connections);
  if (connection !== null) return { kind: 'connected', connection };
  if (server.connectable) return { kind: 'connectable' };
  if (server.transport === 'stdio' || server.transport === 'incomplete') {
    return { kind: server.transport };
  }
  return { kind: 'address' };
}

/** What the MCP dialog starts with for a plugin's server. */
export type McpPrefill = Pick<McpDraft, 'displayName' | 'name' | 'url' | 'header' | 'scheme'>;

/** A header whose value is one placeholder, alone or after `Bearer`: where the key goes. */
const KEY_PLACEHOLDER = /^(bearer\s+)?\$\{[^}]*\}$/i;

/**
 * The MCP dialog's form for a plugin's server: its name, its address, and where its key goes when
 * the plugin says so in one header. The key itself is always the person's to type.
 */
export function mcpPrefill(server: Pick<McpPart, 'name' | 'url' | 'headers'>): McpPrefill {
  const keys = Object.entries(server.headers).filter(([, value]) =>
    KEY_PLACEHOLDER.test(value.trim()),
  );
  const [only] = keys;
  const start: McpPrefill = {
    displayName: oneLine(server.name, 100),
    name: suggestMcpName(server.name),
    url: server.url ?? '',
    header: '',
    scheme: 'bearer',
  };
  if (only === undefined || keys.length > 1) return start;
  const header = only[0].toLowerCase();
  const bearer = /^bearer\s/i.test(only[1].trim());
  if (bearer && header === 'authorization') return start;
  return { ...start, header, scheme: bearer ? 'bearer' : 'raw' };
}

// What an update changes.

/** What an update adds and takes away, by name. A part changed in place is in neither. */
export type PluginChanges = { added: PartNames; removed: PartNames };
export type PartNames = Record<PluginPart, string[]>;

const namesOf = (held: PluginPartsHeld): PartNames => ({
  skills: held.skills.map((skill) => skill.name),
  mcpServers: held.mcpServers.map((server) => server.name),
  agents: held.agents.map((agent) => agent.name),
  commands: held.commands.map((command) => command.name),
  hooks: held.hooks.map((hook) =>
    [hook.event, hook.matcher, hook.command ?? hook.type].filter(Boolean).join(' '),
  ),
});

/** What moving from one read of a plugin to another adds and takes away. */
export function changesBetween(before: PluginPartsHeld, after: PluginPartsHeld): PluginChanges {
  const held = namesOf(before);
  const next = namesOf(after);
  const less = (names: PartNames, without: PartNames): PartNames => ({
    skills: names.skills.filter((name) => !without.skills.includes(name)),
    mcpServers: names.mcpServers.filter((name) => !without.mcpServers.includes(name)),
    agents: names.agents.filter((name) => !without.agents.includes(name)),
    commands: names.commands.filter((name) => !without.commands.includes(name)),
    hooks: names.hooks.filter((name) => !without.hooks.includes(name)),
  });
  return { added: less(next, held), removed: less(held, next) };
}

/** Whether a set of names holds none at all. */
export function noNames(names: PartNames): boolean {
  return PLUGIN_PARTS.every((part) => names[part].length === 0);
}

/**
 * Whether a plugin in the preview can be installed or updated from it: not installed yet, or
 * installed at another commit.
 */
export function previewOffers(preview: Pick<PluginPreview, 'installId' | 'installedCommit' | 'commit'>):
  | 'install'
  | 'update'
  | 'nothing' {
  if (preview.installId === null) return 'install';
  return preview.installedCommit === preview.commit ? 'nothing' : 'update';
}
