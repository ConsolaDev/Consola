import type { components } from './apiContract';
import {
  COMMANDS_SECTION_ID,
  HOOKS_SECTION_ID,
  SKILLS_SECTION_ID,
  SUBAGENTS_SECTION_ID,
} from './pluginsRoute';
import type { Refusal } from './refusal';
import { oneLineOf } from './unseen';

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
/** What installing a plugin would bring: the plugin, then each plugin it needs, each pinned. */
export type PluginPreview = Schemas['PluginPreview'];
/** What updating an installed plugin would do: what it adds, removes and changes first. */
export type PluginUpdatePreview = Schemas['PluginUpdatePreview'];
export type PreviewedPlugin = Schemas['PreviewedPlugin'];
export type MissingPlugin = Schemas['MissingPlugin'];
export type PluginUpdated = Schemas['PluginUpdated'];
export type PluginPartName = Schemas['PluginPartName'];
/** Everything agents would get of a plugin, and nothing else: what an approval covers. */
export type PluginCarried = Schemas['PluginCarried'];
export type CarriedSkill = Schemas['PluginCarriedSkill'];
export type CarriedFile = Schemas['PluginCarriedFile'];
/** What an update changes of what agents get. */
export type CarriedChanges = Schemas['PluginCarriedChanges'];
export type SkillWritten = Schemas['PluginSkillWritten'];
/** Exactly what the person saw in a preview, and approves. */
export type PluginApproval = Schemas['PluginApproval'];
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
  /**
   * A limit for reading GitHub was reached: GitHub's own, or the reads the workspace's members may
   * make. `message` is the API's words for whose and when, null when it sent none; `resetsAt` is
   * when reading may start again, null when GitHub did not say.
   */
  | { kind: 'github-rate-limited'; message: string | null; resetsAt: string | null }
  | { kind: 'marketplace-exists' }
  | { kind: 'invalid-marketplace'; problems: PluginProblem[] }
  | { kind: 'invalid-plugin'; problems: PluginProblem[] }
  /** What would be installed is not exactly what the person saw. */
  | { kind: 'plugin-moved' }
  | { kind: 'already-installed' }
  /** Its marketplace no longer lists it. */
  | { kind: 'plugin-unlisted' }
  /** No sync of its marketplace has stored its files yet. */
  | { kind: 'plugin-not-synced' }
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
  PreviewedPlugin,
  'skills' | 'mcpServers' | 'agents' | 'commands' | 'hooks'
>;

/** Whether it brings nothing Consola reads at all. */
export function bringsNothing(counts: PluginCounts): boolean {
  return PLUGIN_PARTS.every((part) => counts[part] === 0);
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
 * A text of someone else's on one line: its line breaks and runs of space are one space, it is cut
 * to `max` characters, and every character in it a person cannot see (a zero-width space, a
 * bidirectional override, a tag character) is written out (`[U+202E]`), never dropped, so a name
 * reads as what it is.
 */
export function oneLine(text: string, max = NAME_SHOWN_MAX): string {
  return oneLineOf(text, max);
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

/**
 * Where a plugin's files are on GitHub: its folder at its commit, or the commit itself for a plugin
 * at the repository's root. Null for a repository or a commit that is not one, and a folder with a
 * step up (`..`) or a blank step leads to the commit alone.
 */
export function sourceUrl(repository: string, commit: string, path: string): string | null {
  const url = commitUrl(repository, commit);
  if (url === null || path === '') return url;
  const steps = path.split('/');
  if (steps.some((step) => step === '' || step === '.' || step === '..')) return url;
  return `https://github.com/${repository}/tree/${commit}/${steps.map(encodeURIComponent).join('/')}`;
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
export function matchesSearch(query: string, texts: ReadonlyArray<string | undefined>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const held = texts
    .filter((text) => text !== undefined)
    .join('\n')
    .toLowerCase();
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

/**
 * What one entry offers: its install to open, to preview it, why it cannot be installed (in the
 * API's words, `message`, or none), or that no sync has stored its files yet.
 */
export type EntryState =
  | { kind: 'installed'; installId: string }
  | { kind: 'unsupported'; message: string | null }
  | { kind: 'pending' }
  | { kind: 'offered' };

export function entryState(
  entry: Pick<MarketplaceEntry, 'installId' | 'source' | 'state' | 'problem'>,
): EntryState {
  if (entry.installId !== null) return { kind: 'installed', installId: entry.installId };
  if (entry.state === 'refused') {
    const message =
      entry.problem ?? (entry.source.kind === 'unsupported' ? entry.source.message : null);
    return { kind: 'unsupported', message };
  }
  if (entry.source.kind === 'unsupported') {
    return { kind: 'unsupported', message: entry.source.message };
  }
  return entry.state === 'pending' ? { kind: 'pending' } : { kind: 'offered' };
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

// Approving what a preview showed.

/** What a preview shows that an approval sends back: the marketplace's commit, and each plugin's. */
export type Previewed = Pick<PluginPreview, 'marketplaceCommit' | 'plugins'>;

/**
 * The approval of exactly what a preview showed: each plugin at exactly its commit, giving agents
 * exactly what its digest is of.
 */
export function approvalOf(preview: Previewed): PluginApproval {
  return {
    marketplaceCommit: preview.marketplaceCommit,
    plugins: Object.fromEntries(
      preview.plugins.map(({ name, commit, carried }) => [
        name,
        { commit, digest: carried.digest },
      ]),
    ),
  };
}

/** What differs between the preview the person saw and the one read since. */
export type PreviewMoves = {
  /** Plugins at another commit now. */
  moved: PreviewedPlugin[];
  /** Plugins that would give agents something else now. */
  given: PreviewedPlugin[];
  /** Plugins that would come now and did not before. */
  came: PreviewedPlugin[];
  /** Plugins that would have come and no longer would. */
  went: PreviewedPlugin[];
};

export function movesBetween(before: Previewed, after: Previewed): PreviewMoves {
  const was = new Map(before.plugins.map((plugin) => [plugin.name, plugin]));
  const now = new Set(after.plugins.map((plugin) => plugin.name));
  const differ = (by: (plugin: PreviewedPlugin) => string) =>
    after.plugins.filter((plugin) => {
      const held = was.get(plugin.name);
      return held !== undefined && by(held) !== by(plugin);
    });
  return {
    moved: differ((plugin) => plugin.commit),
    given: differ((plugin) => plugin.carried.digest),
    came: after.plugins.filter((plugin) => !was.has(plugin.name)),
    went: before.plugins.filter((plugin) => !now.has(plugin.name)),
  };
}

/** What a preview of an install offers: to install it, or nothing, since it is installed. */
export function previewOffers(
  preview: Pick<PluginPreview, 'installId' | 'canManage'>,
): 'install' | 'nothing' {
  return preview.installId === null && preview.canManage ? 'install' : 'nothing';
}

/** Whether the API names nothing that an update would change of what agents get. */
export function givesTheSame({ beforeUnknown, facts, skills, files }: CarriedChanges): boolean {
  return (
    beforeUnknown === null &&
    facts.length === 0 &&
    skills.length === 0 &&
    files.added.length === 0 &&
    files.removed.length === 0 &&
    files.changed.length === 0
  );
}

/**
 * Whether there is an update to approve: another commit, a plugin it now needs, anything it would
 * change, or an installed plugin agents are not given (`again`), which an update approves again.
 */
export function updateOffers(
  preview: Pick<PluginUpdatePreview, 'from' | 'to' | 'plugins' | 'changes'>,
  again = false,
): boolean {
  const { added, removed, changed, carried } = preview.changes;
  return (
    again ||
    preview.from !== preview.to ||
    preview.plugins.length > 1 ||
    added.length + removed.length + changed.length > 0 ||
    !givesTheSame(carried)
  );
}

/** The skills of a plugin that agents are not given, so its own text is where they are read. */
export function skillsNotGiven(plugin: Pick<PreviewedPlugin, 'skills' | 'carried'>): SkillPart[] {
  const given = new Set(plugin.carried.skills.map((skill) => skill.path));
  return plugin.skills.filter((skill) => !given.has(textPath('skills', skill)));
}

/** Whether a person may ask what a plugin would bring: a private repository is its managers' to read. */
export function mayPreview(
  marketplace: Pick<MarketplaceDetail, 'canManage' | 'visibility'>,
): boolean {
  return marketplace.canManage || marketplace.visibility === 'public';
}

/**
 * Until when a failure holds off asking GitHub again: a limit that resets later than `now`. Null
 * for any other failure, for a limit whose reset nobody said or that has passed, and for a time
 * that cannot be read: then the person may try again.
 */
export function limitedUntil(failure: PluginFailure | null, now: Date): Date | null {
  if (failure?.kind !== 'github-rate-limited' || failure.resetsAt === null) return null;
  const until = new Date(failure.resetsAt);
  return Number.isNaN(until.getTime()) || until.getTime() <= now.getTime() ? null : until;
}

/** Whether a problem of a plugin is that its own repository is out of reach. */
export function elsewhere(
  entry: Pick<MarketplaceEntry, 'source'>,
  marketplace: Pick<MarketplaceDetail, 'repository'>,
): string | null {
  const { source } = entry;
  if (source.kind !== 'github' || sameRepository(source.repository, marketplace.repository)) {
    return null;
  }
  return source.repository;
}
