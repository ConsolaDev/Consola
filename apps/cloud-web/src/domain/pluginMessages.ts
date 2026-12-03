import { changedLines, connectableServers, givenFiles, onlyLineEndsDiffer } from './pluginGiven';
import type { AgentsGet } from './pluginGiven';
import type { FileChanges } from './pluginGiven';
import { whenConnected } from './connections';
import type { McpStart } from './mcpConnections';
import { placeholdersIn, withDefaults } from './placeholders';
import {
  bringsNothing,
  describe,
  notUsedYet,
  oneLine,
  OTHER_PARTS,
  PLUGIN_PARTS,
  shortCommit,
} from './plugins';
import type {
  CarriedChanges,
  CarriedFile,
  CarriedSkill,
  GitHubStanding,
  MarketplaceView,
  McpRow,
  MissingPlugin,
  NamedPlugin,
  OtherPart,
  PluginCarried,
  PluginCounts,
  PluginDependency,
  PluginFailure,
  PluginInstalled,
  PluginPart,
  PluginPartName,
  PluginPartsHeld,
  PluginProblem,
  PluginSummary,
  PluginUpdated,
  PluginUpdatePreview,
  PreviewedPlugin,
  PreviewMoves,
  SkillWritten,
  UsedPartName,
} from './plugins';
import { NO_SKILLS } from './pluginUpdate';
import type { InstalledGiven } from './pluginUpdate';
import { addressFit, addressTemplateOf } from './pluginAddress';
import type { AddressFit, SlotKind } from './pluginAddress';
import { serverKey, serverStart } from './pluginServers';
import type { PluginServerState } from './pluginServers';
import { messageForRefusal } from './refusal';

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
export const INSTALLED_TITLE = 'Installed';
export const MARKETPLACES_TITLE = 'Marketplaces';

/** Said on the list once something was removed from its own page. */
export function removedNotice(title: string): string {
  return `${oneLine(title)} was removed.`;
}

export function pluginsIntro(workspaceName: string): string {
  return `Skills and MCP servers for ${workspaceName}’s agents.`;
}

/** Each kind of part Consola uses: its heading, and one of it in a sentence. */
export const PART_WORDS: Record<PluginPart, { title: string; one: string; many: string }> = {
  skills: { title: 'Skills', one: 'skill', many: 'skills' },
  mcpServers: { title: 'MCP servers', one: 'MCP server', many: 'MCP servers' },
};

/** What the Skills page says under its title, and when no plugin brings any. */
export const SKILLS_INTRO =
  'What the installed plugins teach your agents. A factory’s agents get these skills in every run.';
export const SKILLS_EMPTY = 'No skills yet. They come with the plugins you install.';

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

// What the pages' buttons and loading shapes say.

export const LOADING_PLUGINS = 'Loading the plugins…';
export const LOADING_MARKETPLACE = 'Loading the marketplace…';
export const LOADING_PLUGIN = 'Loading the plugin…';
/** "Loading the skills…". */
export function loadingWords(many: string): string {
  return `Loading the ${many}…`;
}

export const ADD = 'Add';
export const ADDING = 'Adding…';
export const ADDING_MARKETPLACE = 'Reading the repository…';
export const SYNC_NOW = 'Sync now';
export const SYNCING = 'Syncing…';
export const UP_TO_DATE = 'Up to date';
export const REMOVE = 'Remove';
export const REMOVING = 'Removing…';
export const KEEP = 'Keep';
export const INSTALL = 'Install';
export const INSTALLING = 'Installing…';
export const UPDATE = 'Update';
export const UPDATING = 'Updating…';
export const OPEN_IT = 'Open it';
export const DONE = 'Done';
export const CANCEL = 'Cancel';
export const CLOSE = 'Close';
export const TRY_AGAIN = 'Try again';
export const TRYING_AGAIN = 'Trying again…';
export const CLEAR_SEARCH = 'Clear the search';
export const OPENS_GITHUB = ' (opens GitHub in a new tab)';
export const OPENS_TAB = ' (opens in a new tab)';

/** "Add Agent recipes", for a screen reader: what a row's Add adds. */
export function addWords(title: string): string {
  return `Add ${oneLine(title)}`;
}

/** "Sync Sprocket plugins now", for a screen reader: what a row's Sync now syncs. */
export function syncNowWords(title: string): string {
  return `Sync ${oneLine(title)} now`;
}

/** "Remove Review kit": what Remove's question removes. */
export function removeWords(title: string): string {
  return `Remove ${oneLine(title)}`;
}

/** "Update to b7e9a01". */
export function updateToWords(commit: string): string {
  return `Update to ${shortCommit(commit)}`;
}

// Installed plugins.

export const NO_PLUGINS_MANAGE = 'Nothing is installed yet. Pick one below.';
export const NO_PLUGINS_ASK = 'Nothing is installed yet. Ask an owner or admin to install one.';

/** "3 skills · 1 MCP server", or that it brings nothing Consola uses. */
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
  return [countsWords(plugin.counts), oneLine(plugin.repository)].join(' · ');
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

/** "Today by you", "3 days ago": the day of the install, or of the last update, as a fact. */
export function installedFact(
  plugin: Pick<PluginSummary, 'installedAt' | 'installedBy'>,
  personId: string,
  now: Date,
): string | null {
  const day = dayWords(plugin.installedAt, now);
  if (day === null) return null;
  const by = plugin.installedBy === personId ? ' by you' : '';
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}${by}`;
}

/** A plugin's own site, by its host. */
export function siteOf(homepage: string): string {
  try {
    return oneLine(new URL(homepage).host.replace(/^www\./, ''), 60);
  } catch {
    return oneLine(homepage, 60);
  }
}

/** Where a plugin's files came from, for its page: its repository and folder. */
export function folderWords(path: string): string | null {
  return path === '' ? null : `in ${oneLine(path, 200)}`;
}

/** "sprocket/claude-code-marketplace/plugins/review-kit at 4f1c2d3": where its files are. */
export function sourceWords(plugin: { repository: string; path: string; commit: string }): string {
  const where = plugin.path === '' ? plugin.repository : `${plugin.repository}/${plugin.path}`;
  return `${oneLine(where, 300)} at ${shortCommit(plugin.commit)}`;
}

/** An installed plugin's facts on one line: "v1.2.0 · By Sprocket · MIT · Installed today by you". */
export function pluginFacts(
  plugin: Pick<PluginSummary, 'version' | 'installedAt' | 'installedBy'> & {
    author?: string;
    license?: string;
  },
  personId: string,
  now: Date,
): string {
  return [
    versionWords(plugin.version),
    plugin.author === undefined ? null : `By ${oneLine(plugin.author, 80)}`,
    plugin.license === undefined ? null : oneLine(plugin.license, 40),
    installedWords(plugin, personId, now),
  ]
    .filter((fact) => fact !== null && fact !== '')
    .join(' · ');
}

/** A previewed plugin's facts on one line: why it comes, its version, and who may read it. */
export function previewFacts(
  plugin: Pick<PreviewedPlugin, 'neededBy' | 'version' | 'author' | 'license' | 'visibility'>,
): string {
  return [
    plugin.neededBy === null ? null : neededWords(plugin.neededBy),
    versionWords(plugin.version),
    plugin.author === undefined ? null : `By ${oneLine(plugin.author, 80)}`,
    plugin.license === undefined ? null : oneLine(plugin.license, 40),
    plugin.visibility === 'private' ? VISIBILITY_WORDS.private : null,
  ]
    .filter((fact) => fact !== null && fact !== '')
    .join(' · ');
}

/** "Needed by Review kit and Release kit". */
export function neededByWords(plugins: readonly NamedPlugin[]): string {
  return `Needed by ${listed(plugins.map((plugin) => oneLine(plugin.title)))}.`;
}

// What does not run yet.

/** The heading over them. */
export const NOT_RUN_TITLE = 'What won’t work yet';
export const NEEDS_TITLE = 'Needs';
export const DETAILS_TITLE = 'Details';
/** Over why agents get no file of an installed plugin that was meant to give them some. */
export const NOT_GIVEN_NOW = 'Agents get none of its skills';
export const BRINGS_NOTHING = 'This plugin brings nothing Consola uses.';

/**
 * The skills and MCP servers of a plugin that do nothing in Consola yet, a sentence each, so nobody
 * installs one for a part that will not work.
 */
export function notRunWords(held: PluginPartsHeld): string[] {
  const not = notUsedYet(held);
  const words: string[] = [];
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

// What Consola has no use for.

const OTHER_WORDS: Record<OtherPart, string> = {
  agents: 'subagent',
  commands: 'command',
  hooks: 'hook',
};

type WithOthers = Pick<PreviewedPlugin, 'counts' | 'unused'>;

/** "3 commands, 1 hook and themes": all a plugin has that Consola doesn't use; empty for none. */
function othersOf({ counts, unused }: WithOthers): string {
  const counted = OTHER_PARTS.filter((part) => counts[part] > 0).map((part) =>
    plural(counts[part], OTHER_WORDS[part]),
  );
  return listed([...counted, ...unused.map((name) => oneLine(name, 60))]);
}

/** The one line that says what else a plugin has; null for none, or when it has nothing else. */
export function alsoHasWords(plugin: WithOthers): string | null {
  const others = othersOf(plugin);
  if (others === '' || bringsNothing(plugin.counts)) return null;
  return `Also has ${others}, which Consola doesn’t use.`;
}

/** What a plugin is that has nothing Consola uses, in one sentence; null for any other. */
export function onlyHasWords(plugin: WithOthers): string | null {
  const others = othersOf(plugin);
  if (others === '' || !bringsNothing(plugin.counts)) return null;
  return `Agents get nothing from this plugin: it has only ${others}, which Consola doesn’t use.`;
}

/** Beside a skill agents are given, and one they are not. */
export const GIVEN_TO_AGENTS = 'Given to agents';
export const GIVEN_TO_AGENTS_HINT = 'A factory’s agents get this skill in every run.';
export const PERSON_ONLY = 'Only a person can run this';
export const PERSON_ONLY_HINT = 'Its author made it a person’s to run, so agents don’t get it.';

/** Where a plugin an installed one needs stands. */
export function dependencyWords(dependency: PluginDependency): string {
  switch (dependency.status) {
    case 'installed':
      return 'Installed';
    case 'available':
      return 'Not installed: its marketplace has it';
    case 'missing':
      return dependency.marketplace === undefined
        ? 'Not installed: its marketplace doesn’t have it'
        : `Not installed: it is in ${oneLine(dependency.marketplace, 60)}`;
  }
}

// Marketplaces.

export const ADD_MARKETPLACE = 'Add marketplace';
export const AVAILABLE_TITLE = 'Available';
export const NOTHING_LEFT = 'Every plugin these marketplaces list is installed.';
export const NO_PLUGINS_LISTED = 'These marketplaces list no plugin yet.';

/** The page before any marketplace is added: what to do first. */
export const START_TITLE = 'Give your agents their first plugin';
export const START_MANAGE =
  'Plugins come from marketplaces: GitHub repositories that list them. Start with Consola’s, or add your own.';
export const START_ASK =
  'Plugins come from marketplaces: GitHub repositories that list them. Ask an owner or admin to add one.';
export const START_ADD = 'Add Consola’s marketplace';
export const START_OTHER = 'Add your own';

/** The filter that keeps every marketplace's plugins. */
export const ALL_MARKETPLACES = 'All';
export const FILTER_LABEL = 'Show plugins from';

/** "Show all 316". */
export function showAllPluginsWords(count: number): string {
  return `Show all ${count}`;
}

export const AVAILABLE_UNREAD = 'The plugins you can install couldn’t be read.';
export const LOADING_AVAILABLE = 'Loading the plugins you can install…';
export const SEARCH_PLUGINS = 'Search plugins';

/** What the page says when a search keeps no plugin. */
export function noPluginMatches(query: string): string {
  return `No plugin matches “${oneLine(query, 60)}”.`;
}

export const VISIBILITY_WORDS: Record<MarketplaceView['visibility'], string> = {
  public: 'Public',
  private: 'Private',
};

/** "sprocket/claude-code-marketplace · Private · 12 plugins", and who keeps it when it says. */
export function marketplaceMeta(
  marketplace: Pick<MarketplaceView, 'repository' | 'ref' | 'visibility' | 'pluginCount'> & {
    owner?: string;
  },
): string {
  const { repository, ref, visibility, pluginCount, owner } = marketplace;
  return [
    ref === undefined ? oneLine(repository) : `${oneLine(repository)} at ${oneLine(ref, 60)}`,
    VISIBILITY_WORDS[visibility],
    plural(pluginCount, 'plugin'),
    ...(owner === undefined || owner.trim() === '' ? [] : [`By ${oneLine(owner, 80)}`]),
  ].join(' · ');
}

/** Where a marketplace's sync with GitHub stands, as the API answers it. */
export type SyncFacts = Pick<
  MarketplaceView,
  | 'syncState'
  | 'syncWaiting'
  | 'syncedAt'
  | 'syncProblem'
  | 'nextSyncAt'
  | 'readAt'
  | 'readCount'
  | 'pluginCount'
>;

/** What Sync now came to. */
export type SyncOutcome =
  /** It is up to date with GitHub. */
  | 'current'
  /** It goes on. */
  | 'syncing'
  /** A limit stopped it part-way, and it goes on by itself. */
  | 'waiting'
  | 'failed'
  /** GitHub was not asked. */
  | 'held';

/**
 * What Sync now came to. The API answers the same whether it read GitHub or not, so an answer with
 * nothing new means it was not read.
 */
export function syncOutcome(before: SyncFacts, after: SyncFacts): SyncOutcome {
  if (after.syncState === 'syncing') return 'syncing';
  const isSame =
    before.syncState === after.syncState &&
    before.syncedAt === after.syncedAt &&
    before.syncProblem === after.syncProblem &&
    before.nextSyncAt === after.nextSyncAt &&
    before.readAt === after.readAt &&
    before.readCount === after.readCount;
  if (isSame) return 'held';
  if (after.syncState === 'ok') return 'current';
  return after.syncWaiting ? 'waiting' : 'failed';
}

/**
 * What Sync now says when nothing was read, and when the next sync is: it was read too recently, or
 * GitHub or the limit for reading it `refused`.
 */
export function heldWords(sync: Pick<SyncFacts, 'nextSyncAt'>, now: Date, refused = false): string {
  const next = nextWords(sync.nextSyncAt, now);
  const held = refused
    ? 'GitHub can’t be read right now.'
    : 'Not synced again: that happens at most once in ten minutes.';
  return next === null ? held : `${held} The next sync is ${next}.`;
}

/** "commit 4f1c2d3": the commit a marketplace's last finished sync read. */
export function syncedCommitWords(commit: string): string {
  return `commit ${shortCommit(commit)}`;
}

const SINCE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const AT_TIME = new Intl.DateTimeFormat('en', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "just now", "5 minutes ago", "3 hours ago", then as `dayWords`; null for a time unread. */
export function agoWords(at: string, now: Date): string | null {
  const then = new Date(at);
  if (Number.isNaN(then.getTime())) return null;
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return SINCE.format(-minutes, 'minute');
  if (minutes < 24 * 60) return SINCE.format(-Math.floor(minutes / 60), 'hour');
  return dayWords(at, now);
}

/** "at 14:00" today, "on Dec 3, 2026 at 14:00" another day; null for a time unread. */
export function atWords(at: string, now: Date): string | null {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  const sameDay = when.toDateString() === now.toDateString();
  const time = AT_TIME.format(when);
  return sameDay ? `at ${time}` : `on ${ON_DATE.format(when)} at ${time}`;
}

/** When it syncs next: `atWords`, or soon for a time just past, which the next round takes. */
function nextWords(nextSyncAt: string | null, now: Date): string | null {
  if (nextSyncAt === null) return null;
  const isPast = new Date(nextSyncAt).getTime() <= now.getTime();
  return isPast ? 'in a few minutes' : atWords(nextSyncAt, now);
}

/** "Synced 3 hours ago", or, before its first whole sync, "List read 3 hours ago". */
function lastSyncWords(sync: SyncFacts, now: Date): string {
  const synced = sync.syncedAt === null ? null : agoWords(sync.syncedAt, now);
  if (synced !== null) return `Synced ${synced}`;
  const read = agoWords(sync.readAt, now);
  return read === null ? 'Not synced yet' : `List read ${read}`;
}

/** The exact time `lastSyncWords` speaks of, for its title. */
export function lastSyncTitle(sync: SyncFacts, now: Date): string | undefined {
  const exact = atWords(sync.syncedAt ?? sync.readAt, now);
  if (exact === null) return undefined;
  const said = exact.startsWith('at') ? `today ${exact}` : exact;
  return sync.syncedAt === null ? `Its list was read ${said}` : `Synced ${said}`;
}

/** Whether something went wrong: a limit that only holds a sync back is no failure. */
export function syncFailed(sync: Pick<SyncFacts, 'syncState' | 'syncWaiting'>): boolean {
  return sync.syncState === 'failed' && !sync.syncWaiting;
}

/**
 * A marketplace's sync, on one quiet line: when it last synced, that it syncs, how much of it was
 * read and when the rest is, or, when something went wrong, the API's words for it, on one line, and
 * when it tries again. One that did not finish kept what it had read, so it is not said to have
 * failed.
 */
export function syncWords(sync: SyncFacts, now: Date): string {
  const { readCount, pluginCount } = sync;
  const isPart = readCount < pluginCount;
  switch (sync.syncState) {
    case 'syncing':
      return isPart && readCount > 0 ? `Syncing… ${readCount} of ${pluginCount} read` : 'Syncing…';
    case 'ok':
      return lastSyncWords(sync, now);
    case 'failed': {
      const next = nextWords(sync.nextSyncAt, now);
      if (!sync.syncWaiting) {
        const problem = sync.syncProblem === null ? '' : oneLine(sync.syncProblem, 300);
        const said = problem.replace(/[.!?…]+$/u, '');
        const failed =
          said === '' ? 'Last sync didn’t finish.' : `Last sync didn’t finish: ${said}.`;
        return next === null ? failed : `${failed} Next try ${next}.`;
      }
      if (isPart) {
        const rest = `${readCount} of ${pluginCount} read. The rest follow on their own`;
        return next === null ? `${rest}.` : `${rest}; next ${next}.`;
      }
      const last = lastSyncWords(sync, now);
      return next === null ? last : `${last}. Syncs next ${next}.`;
    }
  }
}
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

/**
 * Whose instructions these are, said before anyone approves them: the marketplace's, since whoever
 * writes it chooses each plugin's commit. One with no file for agents has no instructions: then it
 * says what its servers do, or only whom to trust. `updating` when the plugin is installed already.
 */
export function trustWords(
  marketplaceRepository: string,
  updating: boolean,
  get: AgentsGet = { kind: 'files' },
): string {
  const listing = `The marketplace ${oneLine(marketplaceRepository)} lists this ${updating ? 'update' : 'plugin'}`;
  const trust = updating
    ? 'Update only if you trust who writes that marketplace.'
    : 'Install it only if you trust who writes that marketplace.';
  return `${listing}${agentsGetWords(get)} ${trust}`;
}

function agentsGetWords(get: AgentsGet): string {
  switch (get.kind) {
    case 'files':
      return ', and your agents will follow its instructions.';
    case 'servers':
      return get.count === 1
        ? '. Your agents can use its MCP server’s tools once you connect it.'
        : `. Your agents can use its ${get.count} MCP servers’ tools once you connect them.`;
    case 'nothing':
      return '.';
  }
}

/** The heading over them. */
export const TRUST_INSTALL_TITLE = 'Before you install';
export const TRUST_UPDATE_TITLE = 'Before you update';

/** The API's words for a plugin whose files are in another repository, or null for one whose are not. */
export function uncheckedWords(uncheckedCommit: string | null): string | null {
  return uncheckedCommit === null ? null : describe(uncheckedCommit);
}

/** What is pinned. */
export const PINNED = 'Each stays at the commit shown here until an owner or admin updates it.';

/** "From commit 4f1c2d3 to 9a8b7c6." */
export function movesWords(from: string, to: string): string {
  return `From commit ${shortCommit(from)} to ${shortCommit(to)}.`;
}

/** Why a plugin is in the preview, for one another plugin needs. */
export function neededWords(neededBy: string): string {
  return `${oneLine(neededBy)} needs it`;
}

/** The heading over the plugins that come with the one asked for. */
export function alsoInstalled(count: number): string {
  return count === 1
    ? 'Also installs 1 plugin it needs'
    : `Also installs ${count} plugins it needs`;
}

/** The heading over what would not come, though it is needed. */
export const NOT_INSTALLED_TITLE = 'Needed, and not installed with it';

/** The preview was not what would be installed any more: what the dialog says over the new one. */
export function previewMovedWords(moves: PreviewMoves): string {
  const names = (plugins: readonly PreviewedPlugin[]) =>
    listed(plugins.map((plugin) => oneLine(plugin.title)));
  const said: string[] = [];
  if (moves.moved.length > 0) {
    said.push(
      `${names(moves.moved)} ${moves.moved.length === 1 ? 'is at a new commit' : 'are at new commits'}`,
    );
  }
  const otherwise = moves.given.filter((plugin) => !moves.moved.includes(plugin));
  if (otherwise.length > 0) {
    said.push(`${names(otherwise)} would give agents something else than you saw`);
  }
  if (moves.came.length > 0) said.push(`${names(moves.came)} would be installed too`);
  if (moves.went.length > 0) said.push(`${names(moves.went)} would no longer be installed`);
  const what = said.length === 0 ? 'the marketplace was read again' : said.join('; ');
  return `This changed since you opened it: ${what}. Nothing was installed. Look again, then go on.`;
}

export const ALREADY_INSTALLED = 'This plugin is installed.';
export const NOTHING_TO_UPDATE = 'Nothing to update: this is the commit that is installed.';

/** What an update does to the plugin, kind by kind; none when only files inside it changed. */
export const CHANGE_WORDS = { added: 'Adds', removed: 'Removes', changed: 'Changes' } as const;

const KIND_WORDS: Record<UsedPartName['kind'], string> = {
  skill: 'skill',
  mcpServer: 'MCP server',
};

/** "skill `review`": its kind, then its name as files say it. */
export function changedPart(part: UsedPartName): string {
  return `${KIND_WORDS[part.kind]} \`${oneLine(part.name, 160).replaceAll('`', "'")}\``;
}

const OTHER_KINDS: ReadonlyArray<[kind: PluginPartName['kind'], many: string]> = [
  ['agent', 'subagents'],
  ['command', 'commands'],
  ['hook', 'hooks'],
];

/** "The plugin’s commands and hooks change. Consola doesn’t use them."; null when none of them do. */
export function otherChangesWords({
  added,
  removed,
  changed,
}: Omit<PluginUpdatePreview['changes'], 'carried'>): string | null {
  const parts = [...added, ...removed, ...changed];
  const kinds = OTHER_KINDS.filter(([kind]) => parts.some((part) => part.kind === kind));
  if (kinds.length === 0) return null;
  return `The plugin’s ${listed(kinds.map(([, many]) => many))} change. Consola doesn’t use them.`;
}

/** Said only of an update that stands as `same` (`updateStanding`). */
export const NO_CHANGES = 'Nothing agents get changes.';

/** Of an update that stands as `new`, under why. */
export const ALL_AS_NEW =
  'Every file agents would get is listed below as new. Read it as you would before installing it.';
export const NEW_FILE = 'New';

/** The heading over the kinds of parts an update adds, removes and changes. */
export const PARTS_CHANGE_TITLE = 'Parts of the plugin';

// What agents get.

export const GIVEN_TITLE = 'What agents get';
export const SHARED_TITLE = 'Shared files';
export const SHARED_HINT = 'Every skill may read these.';

const COUNT = new Intl.NumberFormat('en');

/** "1 character", "12,400 characters". */
export function textWords(characters: number): string {
  return `${COUNT.format(characters)} ${characters === 1 ? 'character' : 'characters'}`;
}

/** "3 files · 12,400 characters". */
export function filesWords(files: number, characters: number): string {
  return `${plural(files, 'file')} · ${textWords(characters)}`;
}

/** Said of a plugin that gives agents neither a file nor an MCP server. */
export const GIVES_NOTHING =
  'Agents get nothing from this plugin: it has no skills for them, and no MCP server they can use.';

/** Of a plugin with no file for agents: the MCP servers it names for them, or that it gives nothing. */
function noFilesWords(plugin: WithOthers & Pick<PreviewedPlugin, 'mcpServers'>): string {
  const servers = connectableServers(plugin).length;
  if (servers === 0) return onlyHasWords(plugin) ?? GIVES_NOTHING;
  const named = plural(servers, PART_WORDS.mcpServers.one, PART_WORDS.mcpServers.many);
  return `${NO_SKILLS} It names ${named}, which agents can use once ${servers === 1 ? 'it is' : 'they are'} connected.`;
}

/** How much agents get, in a sentence; or why they get none of it, with what they may use instead. */
export function givenWords(
  plugin: WithOthers & {
    carried: Pick<PluginCarried, 'skills' | 'shared' | 'characters' | 'refused'>;
    mcpServers: PreviewedPlugin['mcpServers'];
  },
): string {
  const { carried } = plugin;
  if (carried.refused !== null) return describe(carried.refused);
  const files = givenFiles(carried).length;
  if (files === 0) return noFilesWords(plugin);
  const text = `${textWords(carried.characters)} of text`;
  return files === 1
    ? `Agents get 1 file, ${text}. It is listed here.`
    : `Agents get ${files} files, ${text} in all. Every one of them is listed here.`;
}

/** What of a skill's folder agents do not get, though the skill is there. */
export function skillNotes(skill: Pick<CarriedSkill, 'binaries' | 'withheld'>): string[] {
  const notes: string[] = [];
  if (skill.binaries > 0) {
    notes.push(
      skill.binaries === 1
        ? '1 file in its folder is not text, so agents don’t get it.'
        : `${skill.binaries} files in its folder are not text, so agents don’t get them.`,
    );
  }
  if (skill.withheld > 0) {
    notes.push(
      skill.withheld === 1
        ? 'It names 1 file for servers or hooks, which agents don’t get.'
        : `It names ${skill.withheld} files for servers or hooks, which agents don’t get.`,
    );
  }
  return notes;
}

/** The heading over what else a plugin holds. */
export const NOT_GIVEN_TITLE = 'What agents don’t get';

/** A skill agents would be offered, of a plugin they are given nothing of. */
export const NOT_GIVEN = 'Not given to agents';
export const NOT_GIVEN_HINT = 'Agents are given none of this plugin’s skills';

/**
 * Over an installed plugin agents are given no file of, with why; null when they are given them.
 * `servers` is how many MCP servers it names for them, which its page lists.
 */
export function installedGivenWords(installed: InstalledGiven, servers: number): string | null {
  switch (installed.kind) {
    case 'given':
      return null;
    case 'nothing':
      return servers === 0 ? GIVES_NOTHING : NO_SKILLS;
    case 'refused':
      return `Agents get none of this plugin’s skills. ${installed.reason}`;
    case 'again':
      return `Agents get none of this plugin’s skills until an owner or admin approves it again. ${installed.reason}`;
  }
}
export const REVIEW_AND_UPDATE = 'Review and update';

export function showAllWords(characters: number): string {
  return `Show all (${textWords(characters)})`;
}

/** Under a text cut short. */
export function shownWords(shown: number, characters: number): string {
  return `The first ${COUNT.format(shown)} of ${textWords(characters)}.`;
}

// What an update changes of it.

export const BEFORE = 'Before';
export const AFTER = 'After';

/** The headings over an update's files. */
export const FILES_CHANGE_WORDS: Record<keyof FileChanges<CarriedFile>, (count: number) => string> =
  {
    changed: (count) => `${plural(count, 'file')} changed`,
    added: (count) => `${plural(count, 'file')} added`,
    removed: (count) => `${plural(count, 'file')} removed`,
  };

const FACT_WORDS: Record<CarriedChanges['facts'][number]['what'], string> = {
  name: 'Name',
  title: 'Title',
  description: 'Description',
  version: 'Version',
  repository: 'Repository',
  folder: 'Folder',
  marketplace: 'Marketplace',
};

/** One thing before and after, each on one line; `null` when there was, or would be, none. */
export type BeforeAfter = { label: string; before: string | null; after: string | null };

/** How long a text of a change may be: whole, as the API keeps it. */
const CHANGE_SHOWN_MAX = 2000;

const orNone = (text: string): string | null => {
  const line = oneLine(text, CHANGE_SHOWN_MAX);
  return line === '' ? null : line;
};

/** What names, describes or places the plugin, before and after. */
export function factChanges(facts: CarriedChanges['facts']): BeforeAfter[] {
  return facts.map(({ what, from, to }) => ({
    label: FACT_WORDS[what],
    before: orNone(from),
    after: orNone(to),
  }));
}

/** Who a skill is for. */
function skillFor({ personOnly, given }: SkillWritten): string {
  if (personOnly) return 'Only a person can run it';
  return given === null ? 'Not given to agents' : 'Offered to agents';
}

/** What agents read of a skill, when it is not just what the plugin writes of it. */
function readByAgents({ description, given }: SkillWritten): string | null {
  if (given === null) return null;
  const read = oneLine(given.description, CHANGE_SHOWN_MAX);
  return read === oneLine(description, CHANGE_SHOWN_MAX) ? null : read;
}

/** A skill that comes, goes or is written otherwise: its name, what happens, and what changes. */
export type SkillChange = { name: string; what: string; changes: BeforeAfter[] };

/** Each thing said of a skill, of one version and another: null where there is none. */
const SKILL_FACTS: ReadonlyArray<{ label: string; of: (skill: SkillWritten) => string | null }> = [
  { label: 'Name', of: ({ name }) => orNone(name) },
  { label: 'Name for agents', of: ({ given }) => (given === null ? null : orNone(given.name)) },
  { label: 'Description', of: ({ description }) => orNone(description) },
  { label: 'Agents read', of: readByAgents },
  { label: 'For', of: skillFor },
  {
    label: 'Files that are not text',
    of: ({ given }) =>
      given === null || given.binaries === 0 ? null : notGivenCount(given.binaries),
  },
  {
    label: 'Files for servers or hooks it names',
    of: ({ given }) =>
      given === null || given.withheld === 0 ? null : notGivenCount(given.withheld),
  },
];

const notGivenCount = (count: number): string => `${COUNT.format(count)}, not given to agents`;

/**
 * What an update does to a skill: each thing said of it that differs, with both sides. One that comes
 * or goes shows all that is said of it but its name, on its one side.
 */
export function skillChange({ from, to }: CarriedChanges['skills'][number]): SkillChange | null {
  const skill = to ?? from;
  if (skill === null) return null;
  const both = from !== null && to !== null;
  const changes = SKILL_FACTS.flatMap(({ label, of }) => {
    if (!both && label === 'Name') return [];
    const before = from === null ? null : of(from);
    const after = to === null ? null : of(to);
    return before === after ? [] : [{ label, before, after }];
  });
  return {
    name: oneLine(skill.name),
    what: both ? 'Changed' : to === null ? 'Removed' : 'Added',
    changes,
  };
}

/** Where a changed file differs, so the person need not look for it. */
export function changedLinesWords(before: string, after: string): string {
  if (onlyLineEndsDiffer(before, after)) return 'Only how its lines end changed.';
  const span = changedLines(before, after).after;
  if (span.to < span.from) return 'Only lines were removed. The old text marks them.';
  return span.from === span.to
    ? `Line ${span.from} differs. The rest is the same.`
    : `Lines ${span.from} to ${span.to} hold every change. The rest is the same.`;
}

/** Said once it is installed. */
export function installedNotice(answer: PluginInstalled): string {
  const [first, ...others] = answer.installed.map((plugin) => oneLine(plugin.title));
  if (first === undefined) return 'Installed.';
  if (others.length === 0) return `${first} is installed.`;
  return `${first} is installed, with ${plural(others.length, 'plugin')} it needs: ${listed(others)}.`;
}

/** Said once it is updated. */
export function updatedNotice(answer: PluginUpdated): string {
  const title = oneLine(answer.updated[0]?.title ?? '');
  const added = answer.added.map((plugin) => oneLine(plugin.title));
  const said = title === '' ? 'Updated.' : `${title} is updated.`;
  if (added.length === 0) return said;
  return `${said.slice(0, -1)}, with ${plural(added.length, 'plugin')} it now needs: ${listed(added)}.`;
}

/** A plugin it needs that is not installed, and why. */
export function missingWords(missing: MissingPlugin): string {
  return `${oneLine(missing.name)}, which ${oneLine(missing.neededBy)} needs: ${describe(missing.message)}`;
}

/** Why a member sees only an entry's own words. */
export const PREVIEW_MANAGERS_ONLY =
  'This marketplace is private, so only owners and admins can look inside its plugins.';

/** An entry whose files are in another repository. */
export function elsewhereWords(repository: string): string {
  return `Its files are in ${oneLine(repository)}`;
}

// A marketplace's entries.

export const ENTRY_INSTALL = 'Install';
export const ENTRY_INSTALLED = 'Installed';
export const ENTRY_UNSUPPORTED = 'Can’t be installed';
export const ENTRY_PENDING = 'Not read yet';
export const ENTRY_PENDING_HINT = 'Its files are read at its marketplace’s next sync.';

/** "Install Review kit", for a screen reader: what a row's button is for. */
export function installWords(title: string): string {
  return `${ENTRY_INSTALL} ${oneLine(title)}`;
}

/** How the API's reasons start, so one reads on from "because": a small letter, but for a name. */
const REASON_STARTS = /^(?:(?<word>Its?|The|This|There)|Consola|GitHub)\b/;

/**
 * Why a listed plugin can't be installed, on one line: "Can’t be installed because its texts are
 * over 4 MiB." A reason that starts some other way keeps its own words after a colon.
 */
export function unsupportedWords(message: string | null): string {
  const why = message === null ? '' : describe(message);
  if (why === '') return ENTRY_UNSUPPORTED;
  const start = REASON_STARTS.exec(why);
  if (start === null) return `${ENTRY_UNSUPPORTED}: ${why}`;
  const reason =
    start.groups?.word === undefined ? why : `${why.charAt(0).toLowerCase()}${why.slice(1)}`;
  return `${ENTRY_UNSUPPORTED} because ${reason}`;
}

/** Remove's question, asked in place. */
export function removePluginQuestion(title: string): string {
  return `Remove ${oneLine(title)}? Agents lose its skills from their next run. You can install it again.`;
}

// MCP servers.

export const FROM_PLUGINS = 'From plugins';

/** Said once wherever a plugin's servers are listed: what it takes for an agent to use one. */
export const HOW_AGENTS_USE_SERVERS =
  'An agent can use one once it is connected, granted to its factory and named in the agent’s file.';

/** The same, where the line above it names no server. */
export const HOW_AGENTS_USE_PLUGIN_SERVERS =
  'An agent can use a plugin’s MCP server once it is connected, granted to its factory and named in the agent’s file.';

/** When the plugins could not be read, so their servers are not listed. */
export const PLUGIN_SERVERS_UNREAD = 'The servers your plugins name couldn’t be read.';

export const CONNECT = 'Connect';
/** A plugin's server's link to itself on the MCPs page: to connect it, or to see it there. */
export function serverLinkWords(canConnect: boolean): string {
  return canConnect ? 'Connect in MCPs' : 'See in MCPs';
}

/** That link's name: several servers each have one. */
export function serverLinkLabel(name: string, canConnect: boolean): string {
  return `${canConnect ? 'Connect' : 'See'} ${oneLine(name, 60)} in MCPs`;
}

/** Why a plugin's server has no Connect, or null when it has one or is connected. */
export function serverWords(state: PluginServerState): string | null {
  switch (state.kind) {
    case 'stdio':
      return 'It runs as a program on a computer. The cloud can’t start it yet.';
    case 'sse':
      return 'It uses SSE, an older way to connect that Consola doesn’t have.';
    case 'incomplete':
      return 'The plugin names this server without saying how to reach it.';
    case 'address':
      return 'Its address isn’t one Consola can connect to: it must start with https.';
    case 'connected':
    case 'connectable':
      return null;
  }
}

/** A server whose plugin says nothing of a key: Connect asks the server itself. */
export const SIGN_IN_OR_KEY = 'Connect by signing in, if the server offers it, or with an API key.';

/** What a person should know before connecting a plugin's server, a sentence each. */
export function serverNotes(server: Pick<McpRow, 'headers'>): string[] {
  const key = serverKey(server);
  switch (key.kind) {
    case 'unsaid':
      return [SIGN_IN_OR_KEY];
    case 'many':
      return [
        `This server takes ${key.headers.length} keys, in ${listed(key.headers.map((header) => `\`${oneLine(header, 60)}\``))}. Consola sends one, so it may refuse to connect.`,
      ];
    case 'header':
      return [];
  }
}

/** The parts of a server's address the person fills in as they connect it. */
export function addressPartsWords(url: string | undefined): string | null {
  const names = placeholdersIn(withDefaults(url ?? ''));
  if (names.length === 0) return null;
  return `You fill in ${listed(names.map((name) => oneLine(name, 80)))} in its address`;
}

/** What the MCP dialog starts with, and says, for a plugin's server. Never a key. */
export function mcpStartOf(row: McpRow): McpStart {
  const key = serverKey(row);
  return {
    id: `${row.installId} ${row.name}`,
    draft: serverStart(row),
    template: row.url ?? null,
    keyHint: key.kind === 'header' ? keyHint(key.name, key.written) : null,
    notes: serverNotes(row),
  };
}

/** What the key is, beside its field: the name the plugin gives it, and how it is written. */
function keyHint(name: string, written: string | null): string | null {
  const said = oneLine(name, 80);
  if (said === '') return null;
  if (written === null) return `The plugin calls this key \`${said}\`.`;
  return `The plugin calls this key \`${said}\`, and sends it as \`${oneLine(written, 120)}\`: type it whole, the same way.`;
}

// An address filled in from a plugin's.

/** Under an address the person changed from the plugin's: it is theirs now, and may be added. */
export const NOT_THE_PLUGINS_ADDRESS = 'This address is not the plugin’s.';

/** What a part of a plugin's address may hold, by where it stands. */
const SLOT_WORDS: Record<SlotKind, string> = {
  label: 'one part of a host name: letters, digits and hyphens',
  host: 'a host name, like `mcp.example.com`',
  origin: 'the start of an `https` address, like `https://mcp.example.com`',
  segment: 'one part of the path, with no `/`, `..`, `?`, `#` or `%`',
};

/** What is wrong with an address filled in from a plugin's, or null when nothing is. */
export function addressFitWords(fit: AddressFit): string | null {
  switch (fit.kind) {
    case 'plugin':
    case 'own':
      return null;
    case 'refused':
      return `Fill \`\${${oneLine(fit.slot.name, 80)}}\` with ${SLOT_WORDS[fit.slot.kind]}.`;
    case 'differs':
      return `Fill \`\${${oneLine(fit.name, 80)}}\` with the same value each time it appears.`;
    case 'elsewhere':
      return 'With what you filled in, the address goes somewhere other than the plugin’s. Check each part.';
  }
}

/** How an address stands against the plugin's (`template`), or null when there is none to read. */
function fitAgainst(template: string | null, url: string): AddressFit | null {
  if (template === null) return null;
  const read = addressTemplateOf(template);
  return read === null ? null : addressFit(read, url.trim());
}

/** Why Save is refused for an address filled in from a plugin's, or null when it is not. */
export function pluginAddressProblem(template: string | null, url: string): string | null {
  const fit = fitAgainst(template, url);
  return fit === null ? null : addressFitWords(fit);
}

/** What the address's hint says once the person made it their own, or null. */
export function pluginAddressNote(template: string | null, url: string): string | null {
  if (url.trim() === '') return null;
  return fitAgainst(template, url)?.kind === 'own' ? NOT_THE_PLUGINS_ADDRESS : null;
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

// A row's text.

export const TEXT_LOADING = 'Loading the text…';
export const TEXT_GONE = 'The plugin no longer has this file. Reload to see what it has now.';
export const TEXT_EMPTY = 'This file is empty.';

/** Over a text that holds tag characters or bidirectional controls, which the reader marks. */
export const TEXT_HOLDS_UNSEEN = 'This text holds characters you cannot see.';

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
      return 'No public repository has that name. If it is private, Consola can read it once GitHub is connected.';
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
      return 'GitHub didn’t answer, or this workspace’s reads of it are used up for this hour. Nothing changed. Try again later.';
    case 'github-rate-limited':
      return rateLimitWords(failure.message);
    case 'marketplace-exists':
      return 'That marketplace is added already.';
    case 'invalid-marketplace':
      return withFirst('That repository isn’t a marketplace Consola can read.', failure.problems);
    case 'invalid-plugin':
      return withFirst('This plugin can’t be read.', failure.problems);
    case 'plugin-moved':
      return 'The plugin changed since you opened this. Nothing was changed. Open it again to see it as it is now.';
    case 'already-installed':
      return 'This plugin is installed already.';
    case 'plugin-unlisted':
      return 'Its marketplace no longer lists this plugin, so it can’t be updated. It keeps working as it is.';
    case 'plugin-not-synced':
      return 'Consola hasn’t synced this plugin from GitHub yet. It is ready after its marketplace’s next sync.';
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

/**
 * A limit for reading GitHub, in the API's words, which say whose limit it is (GitHub's, or the
 * workspace's for its members) and when it resets: someone else's text, so on one line. Nothing
 * was changed; with no words of the API's, the page says its own.
 */
export function rateLimitWords(message: string | null): string {
  const said = message === null ? '' : oneLine(message, 400);
  if (said === '') {
    return 'GitHub can’t be read for now: a limit for reading it was reached. Nothing changed.';
  }
  return `${said} Nothing changed.`;
}

/** Why Try again, Add, Refresh, Install or Update waits: the limit has not reset. */
export const UNTIL_LIMIT_RESETS = 'Available again once the limit resets';

/** A sentence, then the first problem's own words when there is one. */
function withFirst(sentence: string, problems: readonly PluginProblem[]): string {
  const [first] = problems;
  if (first === undefined) return sentence;
  const { where, what } = problemWords(first);
  return where === '' ? `${sentence} ${what}` : `${sentence} ${where}: ${what}`;
}
