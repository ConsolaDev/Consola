import { whenConnected } from './connections';
import { messageForRefusal } from './refusal';
import {
  bringsNothing,
  describe,
  notUsedYet,
  oneLine,
  PLUGIN_PARTS,
  shortCommit,
} from './plugins';
import type {
  GitHubStanding,
  HookRow,
  MarketplaceView,
  NamedPlugin,
  PluginCounts,
  PluginDependency,
  PluginFailure,
  PluginInstalled,
  PluginPart,
  PluginPartsHeld,
  PluginPreview,
  PluginProblem,
  PluginServerState,
  PluginSummary,
} from './plugins';

/*
 * What Customize's plugin pages say (CON-268). Plain, short sentences, as the other pages say
 * theirs. A name or a description from a plugin is put on one line first (`oneLine`, `describe`).
 */

/** "1 skill", "3 skills". */
export function plural(count: number, word: string, many = `${word}s`): string {
  return `${count} ${count === 1 ? word : many}`;
}

/** Names as a sentence lists them: "a", "a and b", "a, b and c". */
export function listed(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

// The pages.

export const PLUGINS_TITLE = 'Plugins';

export function pluginsIntro(workspaceName: string): string {
  return `Plugins give ${workspaceName}’s agents new skills and connect them to more servers. Each comes from a marketplace: a GitHub repository that lists plugins.`;
}

/** Each kind of part: its heading, and one of it in a sentence. */
export const PART_WORDS: Record<PluginPart, { title: string; one: string; many: string }> = {
  skills: { title: 'Skills', one: 'skill', many: 'skills' },
  mcpServers: { title: 'MCP servers', one: 'MCP server', many: 'MCP servers' },
  agents: { title: 'Subagents', one: 'subagent', many: 'subagents' },
  commands: { title: 'Commands', one: 'command', many: 'commands' },
  hooks: { title: 'Hooks', one: 'hook', many: 'hooks' },
};

/** The pages that list one kind across every plugin. */
export type PartPage = 'skills' | 'agents' | 'commands' | 'hooks';

/** What each of those pages says under its title. */
export const PART_INTROS: Record<PartPage, string> = {
  skills:
    'What the installed plugins teach your agents. A factory’s agents get these skills in every run.',
  agents:
    'The helpers the installed plugins define. Consola shows them, and does not run them yet.',
  commands:
    'The commands the installed plugins define. Consola shows them, and does not run them yet.',
  hooks:
    'What the installed plugins would run on their own, at set moments. Consola shows them, and never runs them.',
};

/** What each of those pages says when no plugin brings any. */
export const PART_EMPTY: Record<PartPage, string> = {
  skills: 'No skills yet. They come with the plugins you install.',
  agents: 'No subagents yet. They come with the plugins you install.',
  commands: 'No commands yet. They come with the plugins you install.',
  hooks: 'No hooks yet. They come with the plugins you install.',
};

export const GO_TO_PLUGINS = 'Go to Plugins';

/** What the search over a list is called. */
export function searchLabel(many: string): string {
  return `Search ${many}`;
}

/** What a list says when a search keeps nothing. */
export function nothingMatches(query: string): string {
  return `Nothing matches “${oneLine(query, 60)}”.`;
}

export const PLUGINS_STALE = 'Consola Cloud didn’t answer, so this may be out of date.';

// Installed plugins.

export const NO_PLUGINS_MANAGE =
  'No plugin is installed yet. Open a marketplace and choose one to install.';
export const NO_PLUGINS_ASK =
  'No plugin is installed yet. Ask an owner or admin to install one.';

/** "3 skills · 1 MCP server", or that it brings nothing. */
export function countsWords(counts: PluginCounts): string {
  if (bringsNothing(counts)) return 'Nothing Consola uses';
  return PLUGIN_PARTS.filter((part) => counts[part] > 0)
    .map((part) => plural(counts[part], PART_WORDS[part].one, PART_WORDS[part].many))
    .join(' · ');
}

/** "Review kit 1.2.0". */
export function versionWords(version: string | undefined): string | null {
  if (version === undefined || version.trim() === '') return null;
  const said = oneLine(version, 40);
  return /^\d/.test(said) ? `v${said}` : said;
}

/** An installed plugin's line: what it brings, then where it came from. */
export function pluginMeta(plugin: PluginSummary): string {
  return [countsWords(plugin.counts), plugin.repository].join(' · ');
}

export const UPDATE_AVAILABLE = 'Update available';

/** "2 parts of it couldn’t be read". */
export function problemsWords(count: number): string {
  return `${plural(count, 'part')} couldn’t be read`;
}

// English like every other sentence on the page, so "3 days ago" never reads in another language.
const DAYS_AGO = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const ON_DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** "today", "yesterday", "3 days ago", "on Nov 2, 2026"; null for a time that cannot be read. */
export function dayWords(at: string, now: Date): string | null {
  const when = whenConnected(at, now);
  if (when === null) return null;
  switch (when.kind) {
    case 'today':
      return 'today';
    case 'days-ago':
      return DAYS_AGO.format(-when.days, 'day');
    case 'on':
      return `on ${ON_DATE.format(when.date)}`;
  }
}

/** "Installed today by you". The day is of the install, or of the last update. */
export function installedWords(
  plugin: Pick<PluginSummary, 'installedAt' | 'installedBy'>,
  personId: string,
  now: Date,
): string | null {
  const day = dayWords(plugin.installedAt, now);
  if (day === null) return null;
  return `Installed ${day}${plugin.installedBy === personId ? ' by you' : ''}`;
}

/** Where a plugin's files came from, for its page: its repository and folder. */
export function folderWords(path: string): string | null {
  return path === '' ? null : `in ${oneLine(path, 200)}`;
}

/** "Needed by Review kit and Release kit". */
export function neededByWords(plugins: readonly NamedPlugin[]): string {
  return `Needed by ${listed(plugins.map((plugin) => oneLine(plugin.title)))}.`;
}

// What does not run yet.

/**
 * What a plugin brings that Consola does nothing with yet, a sentence each, so nobody installs one
 * for a part that will not work.
 */
export function notRunWords(held: PluginPartsHeld): string[] {
  const not = notUsedYet(held);
  const words: string[] = [];
  if (not.hooks > 0) {
    words.push(`${plural(not.hooks, 'hook')}: Consola never runs a plugin’s hooks.`);
  }
  if (not.agents > 0) {
    words.push(`${plural(not.agents, 'subagent')}: shown, and not run yet.`);
  }
  if (not.commands > 0) {
    words.push(`${plural(not.commands, 'command')}: shown, and not run yet.`);
  }
  if (not.stdio > 0) {
    words.push(
      `${plural(not.stdio, 'MCP server')} that ${not.stdio === 1 ? 'runs' : 'run'} as a program: the cloud can’t start ${not.stdio === 1 ? 'it' : 'them'} yet.`,
    );
  }
  if (not.personOnly > 0) {
    words.push(
      `${plural(not.personOnly, 'skill')} only a person may run: agents don’t get ${not.personOnly === 1 ? 'it' : 'them'}.`,
    );
  }
  return words;
}

/** The parts of a plugin Consola has no use for, in its words. */
export function unusedWords(unused: readonly string[]): string {
  return `It also holds ${listed(unused.map((name) => oneLine(name, 60)))}, which Consola doesn’t use.`;
}

export const PERSON_ONLY = 'Only for people';
export const PERSON_ONLY_HINT = 'Only a person may run this skill, so agents don’t get it.';

// Marketplaces.

export const NO_MARKETPLACES_MANAGE =
  'No marketplace is added yet. Add one to see the plugins it lists.';
export const NO_MARKETPLACES_ASK = 'No marketplace is added yet. Ask an owner or admin to add one.';
export const ADD_MARKETPLACE = 'Add a marketplace';

export const VISIBILITY_WORDS: Record<MarketplaceView['visibility'], string> = {
  public: 'Public',
  private: 'Private',
};

/** "sprocket/claude-code-marketplace · Private · 12 plugins". */
export function marketplaceMeta(
  marketplace: Pick<MarketplaceView, 'repository' | 'ref' | 'visibility' | 'pluginCount'>,
): string {
  const { repository, ref, visibility, pluginCount } = marketplace;
  return [
    ref === undefined ? repository : `${repository} at ${oneLine(ref, 60)}`,
    VISIBILITY_WORDS[visibility],
    plural(pluginCount, 'plugin'),
  ].join(' · ');
}

/** "Read today, at commit 4f1c2d3". */
export function readWords(
  marketplace: Pick<MarketplaceView, 'readAt' | 'commit'>,
  now: Date,
): string {
  const day = dayWords(marketplace.readAt, now);
  return `Read ${day === null ? '' : `${day}, `}at commit ${shortCommit(marketplace.commit)}`;
}

export const REFRESHED = 'Read again from GitHub.';
export const NO_ENTRIES = 'This marketplace lists no plugin.';

/** Remove's question, asked in place. */
export function removeMarketplaceQuestion(title: string): string {
  return `Remove ${oneLine(title)}? Its plugins can’t be installed from here any more. Nothing changes on GitHub.`;
}

/** What stands in the way before anything is asked: the plugins installed from it. */
export function marketplaceInUse(plugins: ReadonlyArray<{ title: string }>): string {
  const names = listed(plugins.map((plugin) => oneLine(plugin.title)));
  return plugins.length === 1
    ? `${names} is installed from it. Remove that plugin first.`
    : `${names} are installed from it. Remove those plugins first.`;
}

/** "2 things in this marketplace couldn’t be read". */
export function marketplaceProblems(count: number): string {
  return `${plural(count, 'thing')} in this marketplace couldn’t be read`;
}

/** A problem on one line: where it is, then what. */
export function problemWords(problem: PluginProblem): { where: string; what: string } {
  return { where: oneLine(problem.path, 200), what: describe(problem.message) };
}

// Adding a marketplace.

export const ADD_MARKETPLACE_INTRO =
  'A marketplace is a GitHub repository that lists plugins, in the format Claude Code reads.';
export const REPOSITORY_HINT = 'Its owner and name, or its address on GitHub.';
export const REF_HINT = 'Leave it empty for the repository’s default branch.';

// Installing and updating.

export function installTitle(name: string): string {
  return `Install ${oneLine(name)}`;
}

export function updateTitle(name: string): string {
  return `Update ${oneLine(name)}`;
}

/** Whose instructions these are, said before anyone installs them. */
export function trustWords(preview: Pick<PluginPreview, 'repository'>): string {
  return `Its instructions come from ${preview.repository}, and your agents will follow them. Install it only if you trust who writes there.`;
}

/** What is pinned: the commit. */
export function pinWords(commit: string): string {
  return `Pinned to commit ${shortCommit(commit)}. It changes only when an owner or admin updates it.`;
}

/** "From 4f1c2d3 to 9a8b7c6". */
export function movesWords(from: string, to: string): string {
  return `From commit ${shortCommit(from)} to ${shortCommit(to)}.`;
}

/** Where a plugin this one needs stands. */
export function dependencyWords(dependency: PluginDependency): string {
  switch (dependency.status) {
    case 'installed':
      return 'Installed';
    case 'available':
      return 'Installed with it';
    case 'missing':
      return dependency.marketplace === undefined
        ? 'Not in this marketplace'
        : `In ${oneLine(dependency.marketplace, 60)}: install it yourself`;
  }
}

/** The preview moved between the read and the press: what the dialog says over the new one. */
export const PREVIEW_MOVED =
  'The plugin changed on GitHub since you opened this. This is how it is now: look again, then go on.';

export const PREVIEW_UP_TO_DATE = 'This is the commit that is installed. There is nothing to update.';

/** Said once it is installed. */
export function installedNotice(answer: PluginInstalled): string {
  const [first, ...others] = answer.installed.map((plugin) => oneLine(plugin.title));
  if (first === undefined) return 'Installed.';
  if (others.length === 0) return `${first} is installed.`;
  return `${first} is installed, with ${plural(others.length, 'plugin')} it needs: ${listed(others)}.`;
}

/** A plugin it needs that was not installed, and why. */
export function missingWords(missing: PluginInstalled['missing'][number]): string {
  return `${oneLine(missing.name)}, which ${oneLine(missing.neededBy)} needs: ${describe(missing.message)}`;
}

export const UPDATED = 'Updated.';

/** An update changed only what is inside the files, so no name was added or taken away. */
export const SAME_NAMES = 'The same parts, with changes inside their files.';

/** Remove's question, asked in place. */
export function removePluginQuestion(title: string): string {
  return `Remove ${oneLine(title)}? Agents lose its skills from their next run. You can install it again.`;
}

// MCP servers.

export const FROM_PLUGINS = 'From plugins';
export const FROM_PLUGINS_INTRO =
  'The servers the installed plugins name. Connect one to let your factories use its tools.';

/** Why a plugin's server has no Connect, or null when it has one or is connected. */
export function serverWords(state: PluginServerState): string | null {
  switch (state.kind) {
    case 'stdio':
      return 'It runs as a program on a computer. The cloud can’t start it yet.';
    case 'incomplete':
      return 'The plugin names this server without saying how to reach it.';
    case 'address':
      return 'Its address isn’t one Consola can connect to: it needs a full https address.';
    case 'connected':
    case 'connectable':
      return null;
  }
}

/** "Needs TRACKER_TOKEN": the values a person fills in. */
export function needsWords(needs: readonly string[]): string | null {
  if (needs.length === 0) return null;
  return `Needs ${listed(needs.map((name) => oneLine(name, 80)))}`;
}

/** How a plugin's server is reached. */
export function serverReach(server: {
  transport: 'http' | 'sse' | 'stdio' | 'incomplete';
  url?: string;
  command?: string;
  args: readonly string[];
}): string | null {
  if (server.url !== undefined) return oneLine(server.url, 300);
  if (server.command === undefined) return null;
  return oneLine([server.command, ...server.args].join(' '), 300);
}

// Hooks.

/** "PostToolUse on Edit". */
export function hookTitle(hook: Pick<HookRow, 'event' | 'matcher'>): string {
  const event = oneLine(hook.event, 80);
  return hook.matcher === undefined || hook.matcher.trim() === ''
    ? event
    : `${event} on ${oneLine(hook.matcher, 120)}`;
}

/** What a hook is, when it runs no command the page can show. */
export function hookTypeWords(type: string): string {
  return `A hook of type ${oneLine(type, 40)}`;
}

// A row's text.

export const TEXT_LOADING = 'Loading the text…';
export const TEXT_GONE = 'The plugin no longer has this file. Reload to see what it has now.';
export const TEXT_EMPTY = 'This file is empty.';

// What went wrong.

/** Whether a failure is a private repository GitHub could let Consola read. */
export function pointsAtGitHub(failure: PluginFailure): boolean {
  return failure.kind === 'repository-not-found';
}

/**
 * Why a repository cannot be read, with what to do about it: connect GitHub, or have the
 * connection cover it. GitHub never says whether a repository is private or not there at all.
 */
export function repositoryNotFound(gitHub: GitHubStanding): string {
  switch (gitHub) {
    case 'not_connected':
      return 'No public repository has that name. If it is private, connect GitHub first.';
    case 'connected':
      return 'No public repository has that name, and it isn’t one your GitHub connection covers. If it is private, let the connection cover it.';
    case 'not_configured':
      return 'No public repository has that name. Private ones can’t be read: GitHub isn’t set up on this server.';
  }
}

/** The link beside it, or null when there is nothing to connect. */
export function gitHubLink(gitHub: GitHubStanding): string | null {
  switch (gitHub) {
    case 'not_connected':
      return 'Connect GitHub';
    case 'connected':
      return 'See your GitHub connection';
    case 'not_configured':
      return null;
  }
}

/** What a page says when a call for plugins came to nothing. */
export function messageForPluginFailure(failure: PluginFailure, gitHub: GitHubStanding): string {
  switch (failure.kind) {
    case 'not-allowed':
      return 'Only this workspace’s owners and admins can change its plugins.';
    case 'marketplace-not-found':
      return 'This marketplace is gone: someone removed it.';
    case 'plugin-not-found':
      return 'This plugin is gone: someone removed it, or its marketplace no longer lists it.';
    case 'repository-not-found':
      return repositoryNotFound(gitHub);
    case 'repository-unavailable':
      return 'GitHub didn’t answer, and nothing changed. Try again in a moment.';
    case 'marketplace-exists':
      return 'That marketplace is added already.';
    case 'invalid-marketplace':
      return withFirst('That repository isn’t a marketplace Consola can read.', failure.problems);
    case 'invalid-plugin':
      return withFirst('This plugin can’t be read.', failure.problems);
    case 'plugin-moved':
      return PREVIEW_MOVED;
    case 'already-installed':
      return 'This plugin is installed already.';
    case 'plugin-unlisted':
      return 'Its marketplace no longer lists this plugin, so it can’t be updated. It keeps working as it is.';
    case 'marketplace-in-use':
      return marketplaceInUse(failure.plugins);
    case 'plugin-needed': {
      const names = listed(failure.plugins.map((plugin) => oneLine(plugin.title)));
      return failure.plugins.length === 1
        ? `${names} needs this plugin. Remove that one first.`
        : `${names} need this plugin. Remove those first.`;
    }
    case 'switched':
    case 'signed-out':
    case 'unavailable':
      return messageForRefusal(failure);
  }
}

/** A sentence, then the first problem's own words when there is one. */
function withFirst(sentence: string, problems: readonly PluginProblem[]): string {
  const [first] = problems;
  if (first === undefined) return sentence;
  const { where, what } = problemWords(first);
  return where === '' ? `${sentence} ${what}` : `${sentence} ${where}: ${what}`;
}
