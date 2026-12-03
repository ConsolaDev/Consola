import type { components } from './apiContract';
import type { Refusal } from './refusal';
import type { UpdateStanding } from './pluginUpdate';
import { oneLineOf } from './unseen';

/**
 * Agent plugins as the web app sees them (CON-268): where they come from (the lists Consola keeps,
 * a GitHub link, a private repository of the workspace), the plugins installed for the whole
 * workspace, and what those plugins bring agents: skills and MCP servers, each in a page of its own
 * under Customize. Agents never get a plugin's subagents,
 * commands and hooks, so the pages only say how many there are (`OTHER_PARTS`). The API is the
 * authority on every rule here. Every name and text of a plugin is someone else's: it is shown as
 * text, on one line where it names something (`oneLine`), and never run.
 */

type Schemas = components['schemas'];

export type PluginsView = Schemas['PluginsView'];
export type PluginSummary = Schemas['PluginSummary'];
export type PluginCounts = Schemas['PluginCounts'];
export type PluginProblem = Schemas['PluginProblem'];
/**
 * Where plugins come from: a list Consola keeps (`list`), a public repository or folder someone
 * linked (`link`), or a private repository of the workspace (`private`).
 */
export type PluginSource = Schemas['PluginSourceView'];
/** A source with the plugins it lists. */
export type PluginSourceDetail = Schemas['PluginSourceDetail'];
/** A plugin a source lists, installed or not. */
export type AvailablePlugin = Schemas['AvailablePlugin'];
/** How the reading of a plugin someone opened stands. */
export type PluginReading = Schemas['PluginReading'];
/** What installing a plugin would bring: the plugin, then each plugin it needs, each pinned. */
export type PluginPreview = Schemas['PluginPreview'];
/** What updating an installed plugin would do: what it adds, removes and changes first. */
export type PluginUpdatePreview = Schemas['PluginUpdatePreview'];
export type PreviewedPlugin = Schemas['PreviewedPlugin'];
export type MissingPlugin = Schemas['MissingPlugin'];
export type PluginUpdated = Schemas['PluginUpdated'];
/** A part an update adds, removes or changes. */
export type PluginPartName = Schemas['PluginPartName'];
/** One of a kind Consola uses. */
export type UsedPartName = PluginPartName & { kind: 'skill' | 'mcpServer' };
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
export type McpRow = Schemas['PluginMcpRow'];
export type SkillPart = Schemas['PluginSkillPart'];
export type McpPart = Schemas['PluginMcpPart'];

/** Whether a private repository can be read: the workspace's GitHub connection. */
export type GitHubStanding = PluginsView['gitHub'];

/** A plugin as an answer names one that stands in the way. */
export type NamedPlugin = { installId: string; title: string };

/** Every way a call for plugins comes to nothing but the caller's refusals. */
export type PluginFailure =
  | Refusal
  | { kind: 'not-allowed' }
  | { kind: 'source-not-found' }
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
  | { kind: 'invalid-source'; problems: PluginProblem[] }
  | { kind: 'invalid-plugin'; problems: PluginProblem[] }
  /** What would be installed is not exactly what the person saw. */
  | { kind: 'plugin-moved' }
  | { kind: 'already-installed' }
  /** Its source no longer lists it. */
  | { kind: 'plugin-unlisted' }
  /** Its files, or those of a plugin it needs, were not read from GitHub yet. */
  | { kind: 'plugin-not-read' }
  | { kind: 'source-in-use'; plugins: NamedPlugin[] }
  | { kind: 'plugin-needed'; plugins: NamedPlugin[] };

// What a plugin brings.

/** The kinds of thing a plugin brings that Consola uses, in the order every page lists them. */
export const PLUGIN_PARTS = ['skills', 'mcpServers'] as const;

export type PluginPart = (typeof PLUGIN_PARTS)[number];

/** Its other kinds, which agents never get: only how many there are is said. */
export const OTHER_PARTS = ['agents', 'commands', 'hooks'] as const;

export type OtherPart = (typeof OTHER_PARTS)[number];

/** What a plugin brings, as an installed one and a preview both answer it. */
export type PluginPartsHeld = Pick<PreviewedPlugin, PluginPart>;

/** Whether a part an update changes is of a kind Consola uses. */
export function isUsedPart(part: PluginPartName): part is UsedPartName {
  return part.kind === 'skill' || part.kind === 'mcpServer';
}

/** Whether it brings nothing Consola uses: no skill and no MCP server. */
export function bringsNothing(counts: PluginCounts): boolean {
  return PLUGIN_PARTS.every((part) => counts[part] === 0);
}

/** What a plugin brings that does nothing in Consola yet. */
export type NotUsedYet = {
  /** Skills only a person may run, which no agent is offered. */
  personOnly: number;
  /** MCP servers that run as a command, which the cloud cannot start. */
  stdio: number;
};

export function notUsedYet(held: PluginPartsHeld): NotUsedYet {
  return {
    personOnly: held.skills.filter((skill) => skill.personOnly).length,
    stdio: held.mcpServers.filter((server) => server.transport === 'stdio').length,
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

/** Whether a text is a repository's name, `owner/name`, so an address of it can be made. */
export function isRepository(text: string): boolean {
  const [owner = '', name = '', ...more] = text.split('/');
  return more.length === 0 && OWNER.test(owner) && NAME.test(name) && name !== '.' && name !== '..';
}

/** The longest link the API takes. */
const LINK_MAX = 500;

/**
 * What is wrong with a GitHub address typed or pasted, before it is sent, or null: which repositories
 * and folders it may be is the API's to say.
 */
export function linkProblem(link: string): string | null {
  const typed = link.trim();
  if (typed === '') return 'Enter a GitHub address, like `github.com/sprocket/agent-plugins`.';
  if (typed.length > LINK_MAX) return `Use an address of at most ${LINK_MAX} characters.`;
  return null;
}

/** A GitHub address as the API takes it: one typed without `https://`, or with `www.`, is the same. */
export function linkOf(typed: string): string {
  const link = typed.trim();
  return link.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, 'https://github.com/');
}

/** A commit as the page names it: its first seven digits. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/** A repository's page on GitHub, or null for a name that is not one. */
export function repositoryUrl(repository: string): string | null {
  return isRepository(repository) ? `https://github.com/${repository}` : null;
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
  if (url === null) return url;
  return folderUrl(repository, commit, path) ?? url;
}

/** Where a plugin nobody read yet is on GitHub: its folder as its repository has it now. */
export function placeUrl(repository: string, path: string): string | null {
  const url = repositoryUrl(repository);
  return url === null ? null : (folderUrl(repository, 'HEAD', path) ?? url);
}

/** A folder of a repository at a commit, or null for none and for one whose steps are no folder's. */
function folderUrl(repository: string, commit: string, path: string): string | null {
  const steps = path.split('/');
  if (steps.some((step) => step === '' || step === '.' || step === '..')) return null;
  return `https://github.com/${repository}/tree/${commit}/${steps.map(encodeURIComponent).join('/')}`;
}

/** Whether two names are the same repository's, which GitHub reads in any case. */
export function sameRepository(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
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

/** A list with fewer rows than this is read at a glance, so it offers no search. */
export const SEARCH_FROM = 8;

/** How many of a long list's plugins are drawn until the person asks for all of them. */
export const ENTRIES_SHOWN = 40;

/**
 * What one listed plugin offers: its install to open, to look at it and install it, or why it can't
 * be installed (in the API's words, `message`, or none). One nobody opened yet is offered as any
 * other: it is read as it is opened.
 */
export type EntryState =
  | { kind: 'installed'; installId: string }
  | { kind: 'unsupported'; message: string | null }
  | { kind: 'offered' };

export function entryState(
  entry: Pick<AvailablePlugin, 'installId' | 'place' | 'state' | 'problem'>,
): EntryState {
  const { installId, place, state, problem } = entry;
  if (installId !== null) return { kind: 'installed', installId };
  const unread = place.kind === 'unsupported' ? place.message : null;
  return state === 'refused' || place.kind === 'unsupported'
    ? { kind: 'unsupported', message: problem ?? unread }
    : { kind: 'offered' };
}

/** Whether a private source's sync has not read a plugin yet, which only that sync does. */
export function waitsForSync(
  entry: Pick<AvailablePlugin, 'state'>,
  source: Pick<PluginSource, 'kind'>,
): boolean {
  return source.kind === 'private' && entry.state === 'not_read';
}

/** A row's own name among rows of every plugin: a plugin may bring two of one name. */
export function rowKey(row: { installId: string; path: string; name: string }): string {
  return `${row.installId}\n${row.path}\n${row.name}`;
}

/**
 * The text of a skill's row, from its plugin as read: the skill at the same place. Null when the
 * plugin no longer has it (it was updated since the list was read).
 */
export function textOf(
  detail: Pick<PluginDetail, 'skills'>,
  row: { path: string; name: string },
): { path: string; text: string } | null {
  const found = detail.skills.find((item) => item.path === row.path && item.name === row.name);
  if (found === undefined) return null;
  return { path: textPath(found), text: found.text };
}

/** The file a skill's text is in: its folder's `SKILL.md`. */
export function textPath({ path }: { path: string }): string {
  return path === '' ? 'SKILL.md' : `${path}/SKILL.md`;
}

// Approving what a preview showed.

/** What a preview shows that an approval sends back: the list's commit, and each plugin's. */
export type Previewed = Pick<PluginPreview, 'listCommit' | 'plugins'>;

/**
 * The approval of exactly what a preview showed: each plugin at exactly its commit, giving agents
 * exactly what its digest is of.
 */
export function approvalOf(preview: Previewed): PluginApproval {
  return {
    listCommit: preview.listCommit,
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

/**
 * Whether there is an update to approve: another commit, a plugin it now needs, a part that changes,
 * or something to approve of what agents get (`standing`).
 */
export function updateOffers(
  preview: Pick<PluginUpdatePreview, 'from' | 'to' | 'plugins' | 'changes'>,
  standing: UpdateStanding,
): boolean {
  const { added, removed, changed } = preview.changes;
  return (
    standing.kind === 'changes' ||
    (standing.kind === 'new' && standing.toApprove) ||
    preview.from !== preview.to ||
    preview.plugins.length > 1 ||
    added.length + removed.length + changed.length > 0
  );
}

/** The skills of a plugin that agents are not given, so its own text is where they are read. */
export function skillsNotGiven(plugin: Pick<PreviewedPlugin, 'skills' | 'carried'>): SkillPart[] {
  const given = new Set(plugin.carried.skills.map((skill) => skill.path));
  return plugin.skills.filter((skill) => !given.has(textPath(skill)));
}

/** Whether a person may open a plugin of a source: a private one is its managers' to look inside. */
export function mayPreview(source: Pick<PluginSource, 'kind'>, canManage: boolean): boolean {
  return canManage || source.kind !== 'private';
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

/** A folder as a list writes it (`./plugins/kit/`), as its steps alone. */
function folderOf(path: string): string {
  return path
    .replace(/^(?:\.?\/)+/, '')
    .replace(/\/+$/, '')
    .replace(/^\.$/, '');
}

/** Where a listed plugin's files are, as far as its list says, or null when Consola can't read them. */
export function placeOf(
  plugin: Pick<AvailablePlugin, 'place'>,
  source: Pick<PluginSource, 'repository'>,
): { repository: string; path: string } | null {
  const { place } = plugin;
  switch (place.kind) {
    case 'path':
      return { repository: source.repository, path: folderOf(place.path) };
    case 'github':
      return { repository: place.repository, path: folderOf(place.path ?? '') };
    case 'unsupported':
      return null;
  }
}
