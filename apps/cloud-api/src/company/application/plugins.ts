import { entryDigest, forRunDigest, forRunShown } from '@consola/factory-spec';
import type {
  MarketplaceEntry,
  Plugin,
  PluginDependency,
  PluginFiles,
  PluginForRun,
  PluginMcpServer,
  PluginProblem,
} from '@consola/factory-spec';
import type { Caller } from '../domain/caller.js';
import { mayManageConnections } from '../domain/connections.js';
import { KEPT_LIST_UNREAD, KEPT_LISTS, keptListOf } from '../../shared/pluginLists.js';
import type { KeptList } from '../../shared/pluginLists.js';
import { sameRepository } from '../../shared/pluginPlace.js';
import { folderKey, isoOf, NEVER_SYNCED, UNUSED_GRACE_SECONDS } from '../../shared/pluginSync.js';
import type { FolderHome, SyncFacts } from '../../shared/pluginSync.js';
import {
  ACCESS_LOST,
  asApproved,
  carriedChanges,
  changesBetween,
  connectable,
  countsOf,
  dependencyState,
  DEPENDENCIES_INSTALLED_MAX,
  entryOf,
  entryStateOf,
  forRunOf,
  givenOf,
  INSTALLED_MAX,
  installFactsOf,
  isAccessLost,
  isSha,
  LINKS_MAX,
  PRIVATE_SOURCES_MAX,
  mayReadSource,
  neededBy,
  NOT_COVERED,
  offeredStateOf,
  readLink,
  REVIEW_BYTES_MAX,
  serverHostsOf,
  shownSync,
  sourceKindOf,
  sourceTitleOf,
  textAt,
  titleOf,
  uncheckedCommitOf,
  updateOf,
  webAddress,
} from '../domain/plugins.js';
import type {
  ApprovedInstall,
  EntryState,
  Listing,
  PluginInstall,
  ReadyEntry,
  SourceKind,
  StoredSource,
} from '../domain/plugins.js';
import type {
  InstalledForRun,
  KeptSource,
  NewSource,
  PluginStore,
  PrivateKey,
  PublicAsker,
  PublicKey,
  PublicListing,
  PublicPart,
  PublicPluginCatalog,
  PublicReading,
  SyncAnswer,
  Unreadable,
} from './pluginPorts.js';
import { coversPrivate, openPrivateByName } from './pluginRepositories.js';
import type { RepositoryAccessPorts } from './pluginRepositories.js';
import { readOwnList } from './pluginSync.js';
import type { PluginSyncs } from './pluginSync.js';
import type {
  AvailablePlugin,
  DependencyView,
  LinkAnswer,
  MissingPlugin,
  NamedInstall,
  PluginApproval,
  PluginComponents,
  PluginDetail,
  PluginParts,
  PluginReading,
  Plugins,
  PluginSourceView,
  PluginSummary,
  PreviewedPlugin,
} from './pluginViews.js';
import type { Ids } from './ports.js';

/*
 * A workspace's agent plugins (CON-268): the sources it sees plugins of, and the plugins installed
 * from them. Every member reads; only owners and admins change anything (`mayManageConnections`). A
 * use case answers in the order it checks: the caller's role (a member is refused before anything is
 * read), the source or the install, what was sent, then what is stored.
 *
 * A source is a list Consola keeps for every workspace, a public repository or folder someone linked,
 * or a private repository of the workspace. Three things read GitHub: a source's sync (a person's
 * Sync now, and on its own), a link's lookup, and opening a plugin of a public source (`read`).
 * Everything else reads what was stored: a public source's from the catalog every workspace shares,
 * a private one's from the workspace's own tables. What asks GitHub waits a while (`SYNC_WAIT_MS`,
 * `READ_WAIT_MS`), then answers how it stands.
 *
 * What is installed is exactly what a person saw: a preview names every plugin with its commit, and
 * the list's own, and an install or update is of exactly those, with the list's entry as it was then,
 * or writes nothing (`moved`). Every text is untrusted, and none is logged.
 */

/** How long a person's Sync now, or a link's lookup, waits before it answers how it stands. */
export const SYNC_WAIT_MS = 20_000;
/** How long opening a plugin waits for it to be read. */
export const READ_WAIT_MS = 8000;

/** What the plugins' use cases need. */
export type PluginPorts = RepositoryAccessPorts & {
  store: PluginStore;
  catalog: PublicPluginCatalog;
  syncs: PluginSyncs;
  ids: Ids;
  /** Resolves after `ms`: how long a person waits for what reads GitHub. */
  wait: (ms: number) => Promise<void>;
};

type Everything = { sources: StoredSource[]; installs: PluginInstall[] };

const nowOf = (ports: { clock: { nowSeconds(): number } }): string =>
  new Date(ports.clock.nowSeconds() * 1000).toISOString();

/** Who a read of what is public is counted for. */
const askerOf = (caller: Caller): PublicAsker => ({
  workspace: caller.workspaceId,
  person: caller.personId,
});

const publicKeyOf = ({ repositoryId, ref, path }: PublicKey): PublicKey => ({
  repositoryId,
  ref,
  path,
});

const privateKeyOf = (source: PrivateKey): PrivateKey => ({
  workspaceId: source.workspaceId,
  sourceId: source.sourceId,
});

/** What an approval of a private source's plugins is held to: its list, at the commit shown. */
const privateListOf = (source: StoredSource) =>
  source.private ? { key: privateKeyOf(source), commit: source.listing.commit } : null;

/** A public listing as company reads it: every ready entry's files are the catalog's. */
function listingOfPublic(listing: PublicListing): Listing {
  const entries: Record<string, EntryState> = {};
  for (const [name, entry] of Object.entries(listing.entries)) {
    entries[name] = entry.state === 'ready' ? { ...entry, home: 'public' } : entry;
  }
  return {
    commit: listing.commit,
    readAt: listing.readAt,
    marketplace: listing.marketplace,
    pluginCount: listing.pluginCount,
    problems: listing.problems,
    entries,
    sync: listing.sync,
  };
}

/** A source with no listing (yet): nothing listed, and a sync to come. */
function noListing(kept: KeptSource): Listing {
  return {
    commit: '',
    readAt: kept.addedAt,
    marketplace: { name: kept.repository, description: '', plugins: [] },
    pluginCount: 0,
    problems: [],
    entries: {},
    sync: NEVER_SYNCED,
  };
}

// What is stored, as a page shows it.

const mcpFacts = (server: PluginMcpServer) => ({ ...server, connectable: connectable(server) });

function summaryOf(install: PluginInstall, source: StoredSource | undefined): PluginSummary {
  const { facts } = install;
  return {
    installId: install.installId,
    name: install.name,
    title: titleOf({ name: install.name, displayName: facts.displayName }),
    description: facts.description,
    ...(facts.version === undefined ? {} : { version: facts.version }),
    sourceId: install.sourceId,
    repository: install.repository,
    commit: install.commit,
    installedAt: install.installedAt,
    installedBy: install.installedBy,
    updateAvailable: updateOf(install, source),
    counts: facts.counts,
    problems: facts.problems,
  };
}

/**
 * When a source's list was last read. A link's is the workspace's own last lookup that found the list
 * to be GitHub's, when that is later: the list is shared, and the time it was read may be another
 * workspace's lookup.
 */
function syncedAtOf(source: StoredSource, kind: SourceKind): string | null {
  const { listing, checkedAt } = source;
  if (kind === 'private') return listing.sync.syncedAt;
  if (listing.commit === '') return null;
  const isLater = kind === 'link' && checkedAt !== null && checkedAt > listing.readAt;
  return isLater ? checkedAt : listing.readAt;
}

/**
 * Of a public list, the plugins this workspace installed whose newest version was not read: GitHub does
 * not answer for one, say. The list is shared, so its own words name no plugin some workspace has.
 */
function unreadOf(source: StoredSource, installs: readonly PluginInstall[]): PluginProblem[] {
  const unread = installs.filter(
    ({ sourceId, name }) =>
      sourceId === source.sourceId &&
      entryOf(source.listing.marketplace, name) !== null &&
      entryStateOf(source, name) === undefined,
  );
  return unread.map(({ name }) => ({
    path: '',
    message: `The newest version of ${name} could not be read yet. What is installed keeps working.`,
  }));
}

function sourceView(
  source: StoredSource,
  installs: readonly PluginInstall[],
  now: number,
): PluginSourceView {
  const { listing, isLost } = source;
  const synced = shownSync(listing.sync, now);
  // Known from what is stored before a sync says so, when GitHub was disconnected.
  const isLostUnsaid = isLost && (synced.state === 'ok' || synced.state === 'waiting');
  const sync: SyncFacts = isLostUnsaid
    ? { ...synced, state: 'failed', problem: NOT_COVERED }
    : synced;
  const isWaiting = sync.state === 'waiting';
  const kind = sourceKindOf(source);
  const isUnused =
    kind === 'link' && installs.every((install) => install.sourceId !== source.sourceId);
  const kept = kind === 'list' ? keptListOf(source) : null;
  const read = () =>
    listing.marketplace.plugins.filter(({ name }) => offeredStateOf(source, name) !== undefined)
      .length;
  return {
    sourceId: source.sourceId,
    kind,
    repository: source.repository,
    ...(source.ref === null ? {} : { ref: source.ref }),
    ...(source.path === '' ? {} : { path: source.path }),
    title: sourceTitleOf(source),
    description: kept?.description ?? listing.marketplace.description,
    pluginCount: listing.pluginCount,
    readCount: kind === 'private' ? read() : null,
    problems:
      kind === 'private' ? listing.problems : [...listing.problems, ...unreadOf(source, installs)],
    syncState: sync.state === 'waiting' ? 'failed' : sync.state,
    syncWaiting: isWaiting,
    syncedAt: syncedAtOf(source, kind),
    syncProblem: sync.problem,
    // A link syncs by itself only once something of it is installed.
    nextSyncAt: sync.state === 'syncing' || isUnused ? null : sync.nextSyncAt,
  };
}

/**
 * A source's plugins, in its own order, with what is inside those the person asking may see inside.
 * One is titled as its list says, else as it says itself there, else by its name.
 */
function entriesOf(
  source: StoredSource,
  installs: readonly PluginInstall[],
  insides: ReadonlyMap<string, Inside>,
): AvailablePlugin[] {
  const { sourceId } = source;
  const installed = new Map(
    installs
      .filter((each) => each.sourceId === sourceId)
      .map((each) => [each.name, each.installId]),
  );
  const { plugins } = source.listing.marketplace;
  return plugins.map((entry) => {
    const { name, displayName, description, version, category, keywords, author } = entry;
    const state = offeredStateOf(source, name);
    const inside = insides.get(name);
    return {
      sourceId,
      name,
      title: titleOf({ name, displayName: displayName ?? inside?.displayName }),
      description,
      ...(version === undefined ? {} : { version }),
      ...(category === undefined ? {} : { category }),
      keywords,
      ...(author === undefined ? {} : { author }),
      place: entry.source,
      installId: installed.get(name) ?? null,
      state: state?.state ?? 'not_read',
      commit: state?.commit ?? null,
      problem: state?.state === 'refused' ? state.problem : null,
      counts: inside?.counts ?? null,
      serverHosts: inside?.serverHosts ?? [],
    };
  });
}

const NO_FILES: PluginFiles = { texts: [], binaries: [] };

function aboutOf(plugin: Plugin) {
  const homepage = webAddress(plugin.homepage);
  return {
    ...(plugin.author === undefined ? {} : { author: plugin.author }),
    ...(homepage === undefined ? {} : { homepage }),
    ...(plugin.license === undefined ? {} : { license: plugin.license }),
    keywords: plugin.keywords,
  };
}

function partsOf(plugin: Plugin, files: PluginFiles): PluginParts {
  return {
    skills: plugin.skills.map((skill) => ({
      ...skill,
      text: textAt(files, skill.path === '' ? 'SKILL.md' : `${skill.path}/SKILL.md`),
    })),
    mcpServers: plugin.mcpServers.map(mcpFacts),
    agents: plugin.agents.map((agent) => ({ ...agent, text: textAt(files, agent.path) })),
    commands: plugin.commands.map((command) => ({ ...command, text: textAt(files, command.path) })),
    hooks: plugin.hooks,
    unused: plugin.unused,
  };
}

function dependenciesOf(plugin: Plugin, source: StoredSource, all: Everything): DependencyView[] {
  return plugin.dependencies.map((needed) => {
    const state = dependencyState(needed, source, all);
    return {
      name: needed.name,
      ...(needed.marketplace === undefined ? {} : { marketplace: needed.marketplace }),
      status: state.status,
      installId: state.status === 'installed' ? state.installId : null,
    };
  });
}

const named = (installs: readonly PluginInstall[]): NamedInstall[] =>
  installs.map(({ installId, name, facts }) => ({
    installId,
    title: titleOf({ name, displayName: facts.displayName }),
  }));

function detailOf(
  install: ApprovedInstall,
  files: PluginFiles | null,
  source: StoredSource,
  all: Everything,
  canManage: boolean,
): PluginDetail {
  const { plugin } = install;
  const given = givenOf(install, files);
  return {
    ...summaryOf(install, source),
    ...aboutOf(plugin),
    ...partsOf(plugin, files ?? NO_FILES),
    canManage,
    source: sourceTitleOf(source),
    path: install.path,
    listRepository: install.marketplaceRepository,
    uncheckedCommit: uncheckedCommitOf(install, source),
    given: given.state,
    notGiven: given.notGiven,
    dependencies: dependenciesOf(plugin, source, all),
    neededBy: named(neededBy(install, all)),
    problemList: plugin.problems,
  };
}

function componentsOf(all: Everything, plugins: ReadonlyMap<string, Plugin>): PluginComponents {
  const titles = new Map(all.sources.map((each) => [each.sourceId, sourceTitleOf(each)]));
  const components: PluginComponents = {
    skills: [],
    mcpServers: [],
  };
  for (const { installId, sourceId, name } of all.installs) {
    const plugin = plugins.get(installId);
    if (!plugin) continue;
    const from = {
      installId,
      plugin: titleOf({ name, displayName: plugin.displayName }),
      source: titles.get(sourceId) ?? '',
    };
    for (const { files: _files, ...skill } of plugin.skills) {
      components.skills.push({ ...from, ...skill });
    }
    for (const server of plugin.mcpServers) {
      components.mcpServers.push({ ...from, ...mcpFacts(server) });
    }
  }
  return components;
}

// What an install would bring, from what was stored.

/** A plugin to be installed: its entry, where its stored files are, and what was read of it. */
type PlannedPlugin = {
  name: string;
  neededBy: string | null;
  entry: MarketplaceEntry;
  home: FolderHome;
  repository: string;
  marketplaceRepository: string;
  commit: string;
  path: string;
  digest: string;
  bytes: number;
  plugin: Plugin;
  files: PluginFiles;
  /** The one object of it: all a run would get, its digest, which an approval names, and its size. */
  given: PluginForRun;
  forRunDigest: string;
  carried: number;
};

/** How many plugins one query reads, so that only so many are in memory at once. */
export const INSIDES_PER_READ = 50;

type Inside = Pick<AvailablePlugin, 'counts' | 'serverHosts'> & {
  displayName: string | undefined;
};

/**
 * What is inside a source's ready plugins, by their names: a few facts of each, from what was last
 * read of it, with no file. A plugin that was read again after `source` was
 * read is left out, so nothing is said of a commit other than the one shown.
 */
async function insidesOf(
  ports: Pick<PluginPorts, 'store' | 'catalog'>,
  source: StoredSource,
): Promise<Map<string, Inside>> {
  const { commit: listCommit, marketplace: list } = source.listing;
  const wanted = list.plugins.flatMap(({ name }) => {
    const state = offeredStateOf(source, name);
    return state?.state === 'ready' ? [{ name, key: folderKey(state), digest: state.digest }] : [];
  });
  const insides = new Map<string, Inside>();
  for (let at = 0; at < wanted.length; at += INSIDES_PER_READ) {
    const batch = wanted.slice(at, at + INSIDES_PER_READ);
    const names = batch.map(({ name }) => name);
    const ready: ReadonlyMap<string, Omit<ReadyEntry, 'home'>> = source.private
      ? await ports.store.privateReady(privateKeyOf(source), names, listCommit)
      : await ports.catalog.ready(publicKeyOf(source), names, listCommit);
    for (const { name, key, digest } of batch) {
      const found = ready.get(name);
      if (found?.digest !== digest || folderKey(found) !== key) continue;
      const { summary } = found;
      const { displayName } = summary;
      const serverHosts = serverHostsOf(summary);
      insides.set(name, { counts: countsOf(summary), serverHosts, displayName });
    }
  }
  return insides;
}

/** A source's plugins, as the person asking is shown them. */
async function availableOf(
  ports: Pick<PluginPorts, 'store' | 'catalog'>,
  caller: Caller,
  source: StoredSource,
  installs: readonly PluginInstall[],
): Promise<AvailablePlugin[]> {
  // Every member sees what a source lists; inside a private one, only who may preview it.
  const insides = mayReadSource(caller.role, source)
    ? await insidesOf(ports, source)
    : new Map<string, Inside>();
  return entriesOf(source, installs, insides);
}

/** Of what a plugin needs, the plugins its own source can bring with it. */
const toBeHad = (
  needed: readonly PluginDependency[],
  source: StoredSource,
  all: Everything,
): string[] =>
  needed.flatMap((each) =>
    dependencyState(each, source, all).status === 'available' ? [each.name] : [],
  );

const reading = (
  state: PluginReading['state'],
  more: Partial<Omit<PluginReading, 'state'>> = {},
): PluginReading => ({ state, problem: null, resumesAt: null, ...more });

/** How one plugin of a private source stands, what it needs aside: only its source's sync reads it. */
function storedReading(source: StoredSource, name: string): PublicReading {
  const state = offeredStateOf(source, name);
  if (state?.state === 'ready') return { state: 'ready' };
  if (state?.state === 'refused') return { state: 'refused', problem: state.problem };
  const { sync } = source.listing;
  return sync.state === 'syncing'
    ? { state: 'reading' }
    : { state: 'waiting', resumesAt: sync.nextSyncAt };
}

type Refusal =
  | { kind: 'invalid-plugin'; problems: PluginProblem[] }
  | { kind: 'not-read' }
  | { kind: 'moved' };

type Plan =
  | {
      kind: 'planned';
      plugins: PlannedPlugin[];
      missing: MissingPlugin[];
      /** The installs it needs, by their ids. */
      relies: string[];
    }
  | Refusal;

const invalidPlugin = (
  message: string,
  path = '',
): Extract<Refusal, { kind: 'invalid-plugin' }> => ({
  kind: 'invalid-plugin',
  problems: [{ path, message }],
});

const TOO_MANY_PLUGINS = invalidPlugin(
  `A workspace installs at most ${INSTALLED_MAX.installs} plugins, and at most ${INSTALLED_MAX.carried / 1024 / 1024} MB of files for agents with them: remove some first.`,
);

const TOO_MUCH_TO_REVIEW =
  'With the plugins before it, it is more than one review shows: install it on its own first.';

const PRIVATE_FOLDER =
  'This repository is private. Link to the repository itself: all its plugins join your list.';

const tooMany = (message: string) => ({
  kind: 'invalid-source' as const,
  problems: [{ path: 'link', message }],
});
const TOO_MANY_SOURCES = tooMany(
  `A workspace has at most ${PRIVATE_SOURCES_MAX} private sources: remove one first.`,
);
const TOO_MANY_LINKS = tooMany(
  `A workspace has at most ${LINKS_MAX} links. One that nothing is installed from goes two hours after it was last looked up.`,
);

/**
 * What a plugin installed or approved now would hold, as it is stored. Only as
 * many bytes of texts are read as there is room for in one review: `room` is what is left of it. A
 * public source's are only those whose repository was found public lately, and those the workspace
 * has already: any other is not read, so whoever asks has it read again first. A private source's
 * are read by its sync alone, so what it last found stands until the next one.
 */
async function plannedOf(
  ports: PluginPorts,
  source: StoredSource,
  installs: readonly PluginInstall[],
  names: readonly string[],
  room: { bytes: number },
): Promise<Map<string, Omit<PlannedPlugin, 'neededBy'> | Refusal>> {
  const answers = new Map<string, Omit<PlannedPlugin, 'neededBy'> | Refusal>();
  const wanted: string[] = [];
  for (const name of names) {
    const state = source.private ? offeredStateOf(source, name) : entryStateOf(source, name);
    if (state === undefined) answers.set(name, { kind: 'not-read' });
    else if (state.state === 'refused') answers.set(name, invalidPlugin(state.problem));
    else wanted.push(name);
  }
  if (wanted.length === 0) return answers;
  // Where each led and what was read of it come together, of one sync and of this very reading of
  // the list. A sync since `source` was read answers none that could be of two.
  const { commit: listCommit } = source.listing;
  const ready: ReadonlyMap<string, ReadyEntry> = source.private
    ? await ports.store.privateReady(privateKeyOf(source), wanted, listCommit)
    : publicReady(
        await ports.catalog.installable(
          publicKeyOf(source),
          wanted,
          listCommit,
          installs.filter(({ home }) => home === 'public'),
        ),
      );
  for (const name of wanted) {
    const entry = entryOf(source.listing.marketplace, name);
    const found = ready.get(name);
    if (!entry || !found) {
      answers.set(name, { kind: 'not-read' });
      continue;
    }
    const { home, repository, commit, path, digest, bytes, summary } = found;
    if (bytes > room.bytes) {
      answers.set(name, invalidPlugin(TOO_MUCH_TO_REVIEW));
      continue;
    }
    room.bytes -= bytes;
    const key = { repository, commit, path, digest };
    const files =
      home === 'private'
        ? await ports.store.privateFiles(privateKeyOf(source), key)
        : await ports.catalog.files(key);
    if (files === null) {
      answers.set(name, { kind: 'not-read' });
      continue;
    }
    const marketplaceRepository = source.repository;
    const approved = { name, repository, marketplaceRepository, entry, plugin: summary, files };
    const given = forRunOf(approved);
    const carried = charactersOf(given);
    if (carried > room.bytes) {
      answers.set(name, invalidPlugin(TOO_MUCH_TO_REVIEW));
      continue;
    }
    // Both are shown: what it holds, and what a run gets, whose placeholders are filled in.
    room.bytes -= carried;
    answers.set(name, {
      ...approved,
      ...{ home, commit, path, digest, bytes, given, carried },
      forRunDigest: forRunDigest(given),
    });
  }
  return answers;
}

const charactersOf = ({ files }: PluginForRun): number =>
  files.reduce((total, file) => total + file.content.length, 0);

const publicReady = (
  found: ReadonlyMap<string, Omit<ReadyEntry, 'home'>>,
): Map<string, ReadyEntry> =>
  new Map([...found].map(([name, entry]) => [name, { ...entry, home: 'public' }]));

/**
 * Everything installing `first` brings: it, then the plugins it needs that the same source lists and
 * the workspace does not have, and what those need in turn; and the ones that cannot be had, with
 * why. While one of them is not read there is no plan (`not-read`): nobody installs a plugin short of
 * what it needs only because GitHub was not read yet. With an approval, it is exactly what was
 * approved or `moved`: of the same reading of the list, with no plugin more, none fewer and none at
 * another commit.
 */
async function planOf(
  ports: PluginPorts,
  source: StoredSource,
  all: Everything,
  first: string,
  approval?: PluginApproval,
): Promise<Plan> {
  const approvedFor = (name: string) =>
    approval && Object.hasOwn(approval.plugins, name) ? approval.plugins[name] : undefined;
  const isApproved = ({ name, commit, forRunDigest: digest }: Omit<PlannedPlugin, 'neededBy'>) => {
    const approved = approvedFor(name);
    return approved?.commit === commit && approved.digest === digest;
  };
  if (source.isLost) return invalidPlugin(ACCESS_LOST);
  if (approval) {
    if (approval.listCommit !== source.listing.commit) return { kind: 'moved' };
    const commits = Object.values(approval.plugins).map((each) => each.commit);
    if (approvedFor(first) === undefined || !commits.every(isSha)) return { kind: 'moved' };
  }
  const room = { bytes: REVIEW_BYTES_MAX };
  const main = (await plannedOf(ports, source, all.installs, [first], room)).get(first);
  if (!main || 'kind' in main) return main ?? { kind: 'not-read' };
  if (approval && !isApproved(main)) return { kind: 'moved' };

  const plugins: PlannedPlugin[] = [{ ...main, neededBy: null }];
  const missing: MissingPlugin[] = [];
  const relies = new Set<string>();
  const taken = new Set([first]);
  let level = plugins;
  while (level.length > 0) {
    const asked = new Map<string, string>();
    for (const { name: by, plugin } of level) {
      for (const dependency of plugin.dependencies) {
        const { name } = dependency;
        const state = dependencyState(dependency, source, all);
        if (state.status === 'missing') {
          missing.push({ name, neededBy: by, message: state.message });
          continue;
        }
        if (state.status === 'installed') relies.add(state.installId);
        if (state.status === 'installed' || taken.has(name)) continue;
        taken.add(name);
        // The first is in `taken` too.
        if (taken.size > DEPENDENCIES_INSTALLED_MAX + 1) {
          const message = `One install brings at most ${DEPENDENCIES_INSTALLED_MAX} plugins with it.`;
          missing.push({ name, neededBy: by, message });
        } else asked.set(name, by);
      }
    }
    const answers = await plannedOf(ports, source, all.installs, [...asked.keys()], room);
    level = [];
    for (const [name, by] of asked) {
      const answer = answers.get(name) ?? { kind: 'not-read' as const };
      if ('kind' in answer) {
        if (answer.kind !== 'invalid-plugin') return { kind: 'not-read' };
        const message = answer.problems[0]?.message ?? 'It could not be read.';
        missing.push({ name, neededBy: by, message });
      } else level.push({ ...answer, neededBy: by });
    }
    plugins.push(...level);
  }
  if (approval) {
    const approved = Object.keys(approval.plugins);
    const exact = approved.length === plugins.length && plugins.every(isApproved);
    if (!exact) return { kind: 'moved' };
  }
  return { kind: 'planned', plugins, missing, relies: [...relies] };
}

function previewedPlugin(
  planned: PlannedPlugin,
  source: StoredSource,
  all: Everything,
): PreviewedPlugin {
  const { name, plugin, files } = planned;
  return {
    name,
    title: titleOf({ name, displayName: plugin.displayName }),
    description: plugin.description,
    ...(plugin.version === undefined ? {} : { version: plugin.version }),
    ...aboutOf(plugin),
    ...partsOf(plugin, files),
    neededBy: planned.neededBy,
    repository: planned.repository,
    path: planned.path,
    visibility: planned.home === 'private' ? 'private' : 'public',
    commit: planned.commit,
    uncheckedCommit: uncheckedCommitOf(planned, source),
    dependencies: dependenciesOf(plugin, source, all),
    counts: countsOf(plugin),
    carried: forRunShown(planned.given),
    problems: plugin.problems,
  };
}

function previewOf(
  caller: Caller,
  source: StoredSource,
  all: Everything,
  name: string,
  plan: Extract<Plan, { kind: 'planned' }>,
) {
  const plugins = plan.plugins.map((each) => previewedPlugin(each, source, all));
  return {
    sourceId: source.sourceId,
    source: sourceTitleOf(source),
    listRepository: source.repository,
    listCommit: source.listing.commit,
    canManage: mayManageConnections(caller.role),
    name,
    title: plugins[0]?.title ?? name,
    plugins,
    missing: plan.missing,
  };
}

/** A kept list's source as it is written when something of it is installed. */
const newSourceOf = (
  { workspaceId, sourceId, repository, repositoryId, ref, path }: StoredSource,
  caller: Caller,
  ports: PluginPorts,
): NewSource => ({
  ...{ workspaceId, sourceId, repository, repositoryId, ref, path, private: false },
  ...{ addedBy: caller.personId, addedAt: nowOf(ports), checkedAt: null },
});

const installOf = (
  ports: PluginPorts,
  caller: Caller,
  source: StoredSource,
  planned: PlannedPlugin,
  installId = ports.ids.newId(),
): ApprovedInstall => ({
  workspaceId: caller.workspaceId,
  installId,
  sourceId: source.sourceId,
  name: planned.name,
  home: planned.home,
  repository: planned.repository,
  commit: planned.commit,
  path: planned.path,
  digest: planned.digest,
  bytes: planned.bytes,
  marketplaceRepository: planned.marketplaceRepository,
  forRunDigest: planned.forRunDigest,
  carried: planned.carried,
  entryDigest: entryDigest(planned.entry),
  facts: installFactsOf(planned.plugin),
  entry: planned.entry,
  plugin: planned.plugin,
  installedBy: caller.personId,
  installedAt: nowOf(ports),
});

/** A kept list as a workspace sees it, with no row of its own until something of it is installed. */
const madeUpSource = (workspaceId: string, list: KeptList): KeptSource => ({
  workspaceId,
  sourceId: list.sourceId,
  repository: list.repository,
  repositoryId: list.repositoryId,
  ...{ ref: null, path: '', private: false, listing: null },
  ...{ addedBy: '', addedAt: new Date(0).toISOString(), checkedAt: null },
});

/** The lists Consola keeps, then the private sources, then the links, each as they were added. */
function inOrder(workspaceId: string, kept: readonly KeptSource[]): KeptSource[] {
  const of = (kind: SourceKind) => kept.filter((each) => sourceKindOf(each) === kind);
  const lists = of('list');
  return [
    ...KEPT_LISTS.map(
      (list) =>
        lists.find((each) => each.repositoryId === list.repositoryId) ??
        madeUpSource(workspaceId, list),
    ),
    ...of('private'),
    ...of('link'),
  ];
}

/**
 * How much of a public source's list a use case reads, besides the plugins installed from it, which
 * are always read: all of it, the plugins named, or (null) no more. A list may be more than a
 * megabyte, and a workspace may have thirty links, so each is read whole only where it is asked for.
 */
type PartOf = (source: KeptSource) => 'all' | readonly string[] | null;

const installedOnly: PartOf = () => null;
const allOfLists: PartOf = (source) => (sourceKindOf(source) === 'list' ? 'all' : null);
const allOf =
  (sourceId: string): PartOf =>
  (source) =>
    source.sourceId === sourceId ? 'all' : null;
const someOf =
  (sourceId: string, names: readonly string[]): PartOf =>
  (source) =>
    source.sourceId === sourceId ? names : null;

/** The parts of the public sources' lists to read. A link nothing is installed from has none. */
function publicParts(
  sources: readonly KeptSource[],
  installs: readonly PluginInstall[],
  partOf: PartOf,
): PublicPart[] {
  const installed = new Map<string, string[]>();
  for (const { sourceId, name } of installs) {
    installed.set(sourceId, [...(installed.get(sourceId) ?? []), name]);
  }
  return sources.flatMap((source): PublicPart[] => {
    const part = partOf(source);
    const its = installed.get(source.sourceId) ?? [];
    const isUnused = part === null && its.length === 0 && sourceKindOf(source) === 'link';
    if (source.private || isUnused) return [];
    const names = part === 'all' ? null : [...new Set([...its, ...(part ?? [])])];
    return [{ ...publicKeyOf(source), names }];
  });
}

/**
 * What a workspace sees plugins of, each with its listing, wherever that is stored, and its installs.
 * Of a public source's list only a part is read (`partOf`).
 */
async function everythingOf(
  ports: Pick<PluginPorts, 'store' | 'github' | 'installations'> & {
    catalog: Pick<PublicPluginCatalog, 'listings' | 'offered'>;
  },
  workspaceId: string,
  partOf: PartOf,
): Promise<Everything> {
  const stored = await ports.store.everything(workspaceId);
  const kept = inOrder(workspaceId, stored.sources);
  // What the workspace holds of GitHub now: none when this server has no GitHub App.
  const asksHeld = ports.github !== null && kept.some((each) => each.private);
  const held = asksHeld ? await ports.installations.ofWorkspace(workspaceId) : [];
  const heldIds = held.map((each) => each.id);
  const listings = await ports.catalog.listings(publicParts(kept, stored.installs, partOf));
  // A private source's entries of public repositories are offered only while those are public.
  const isOffered = await ports.catalog.offered(
    kept.flatMap(({ listing }) =>
      Object.values(listing?.entries ?? {}).flatMap((entry) =>
        entry.state === 'ready' && entry.home === 'public' ? [entry] : [],
      ),
    ),
  );
  const offeredOf = (listing: Listing): Listing => ({
    ...listing,
    entries: Object.fromEntries(
      Object.entries(listing.entries).map(([name, entry]) => [
        name,
        entry.state === 'ready' && entry.home === 'public'
          ? { ...entry, isOffered: isOffered.has(folderKey(entry)) }
          : entry,
      ]),
    ),
  });
  const sources = kept.map((each): StoredSource => {
    if (each.private) {
      const listing = each.listing ?? noListing(each);
      const isLost = listing.access !== undefined && isAccessLost(listing.access, heldIds);
      return { ...each, listing: offeredOf(listing), isLost };
    }
    const found = listings.find(
      (listing) =>
        listing.repositoryId === each.repositoryId &&
        listing.ref === each.ref &&
        listing.path === each.path,
    );
    if (!found) return { ...each, listing: noListing(each), isLost: false };
    // Its name is the one its repository has now.
    const listing = listingOfPublic(found);
    return { ...each, repository: found.repository, listing, isLost: false };
  });
  return { sources, installs: stored.installs };
}

/**
 * The kept list a link names by its repository, with no ref, so that nothing is asked of GitHub. The
 * name only leads to the list the code holds, which is read by its repository's id: whoever holds
 * the name now, nothing of theirs is shown.
 */
const keptListNamed = (repository: string): KeptList | null =>
  KEPT_LISTS.find((each) => sameRepository(each.repository, repository)) ?? null;

const GITHUB_LIMITED =
  'Consola can read only so much from GitHub an hour, and that is used up for now.';

/** The words name no time: a page says it (`resetsAt`), in its reader's own zone. */
const TOO_MANY_FAILED = 'Too many links that lead nowhere.';

type UnreadableAnswer = Extract<
  LinkAnswer,
  { kind: 'repository-not-found' | 'repository-unavailable' | 'github-limited' }
>;

/** What a read GitHub, or a share of it, stopped answers. */
function unreadableAnswer(failure: Unreadable): UnreadableAnswer {
  switch (failure.kind) {
    case 'not-found':
      return { kind: 'repository-not-found' };
    case 'unavailable':
      return { kind: 'repository-unavailable' };
    case 'rate-limited': {
      const { resetsAt } = failure;
      return { kind: 'github-limited', message: GITHUB_LIMITED, resetsAt };
    }
  }
}

/** An install of the workspace and the source it came from, which stays while it is installed. */
function installAndSource(
  all: Everything,
  installId: string,
): { install: PluginInstall; source: StoredSource } | null {
  const install = all.installs.find((each) => each.installId === installId);
  const source = all.sources.find((each) => each.sourceId === install?.sourceId);
  return install && source ? { install, source } : null;
}

/** An install's stored files, wherever they live, or null when none are. */
const filesOfInstall = (
  ports: {
    store: Pick<PluginStore, 'privateFiles'>;
    catalog: Pick<PublicPluginCatalog, 'files'>;
  },
  install: PluginInstall,
): Promise<PluginFiles | null> => {
  const { repository, commit, path, digest } = install;
  return install.home === 'private'
    ? ports.store.privateFiles(privateKeyOf(install), { commit, path, digest })
    : ports.catalog.files({ repository, commit, path, digest });
};

/** The plugins' use cases, on the ports the deployment has. */
export function createPlugins(ports: PluginPorts): Plugins {
  const { store, catalog } = ports;
  const now = () => ports.clock.nowSeconds();
  /** How many sources a workspace may have now. */
  const sourcesMax = () => ({
    private: PRIVATE_SOURCES_MAX,
    links: LINKS_MAX,
    unusedBefore: isoOf(now() - UNUSED_GRACE_SECONDS),
  });

  /** A sync, waited for a while: what it did, or null when it goes on after the answer. */
  const waitedFor = <T>(sync: Promise<T>): Promise<T | null> =>
    Promise.race([sync, ports.wait(SYNC_WAIT_MS).then(() => null)]);

  /** A source with all its list, or the part of it named, beside everything else there is. */
  const sourceNow = async (caller: Caller, sourceId: string, partOf = allOf(sourceId)) => {
    const all = await everythingOf(ports, caller.workspaceId, partOf);
    const source = all.sources.find((each) => each.sourceId === sourceId);
    return { all, source };
  };

  /** Everything there is, with all of the list an install came from; null when there is no such install. */
  const ofInstall = async (caller: Caller, installId: string): Promise<Everything | null> => {
    const install = await store.approved(caller.workspaceId, installId);
    return install && everythingOf(ports, caller.workspaceId, allOf(install.sourceId));
  };

  /** A source with its plugins, or the one of them a link named. */
  const detailOfSource = async (
    caller: Caller,
    source: StoredSource,
    all: Everything,
    only: string | null = null,
  ) => {
    const plugins = await availableOf(ports, caller, source, all.installs);
    return {
      canManage: mayManageConnections(caller.role),
      source: sourceView(source, all.installs, now()),
      plugins: only === null ? plugins : plugins.filter(({ name }) => name === only),
    };
  };

  /** The answer of a link that led to a source, by its id: never by a name, which changes hands. */
  async function linked(
    caller: Caller,
    sourceId: string,
    only: string | null = null,
  ): Promise<LinkAnswer> {
    const { all, source } = await sourceNow(caller, sourceId);
    // Gone this moment: the same link finds it again.
    if (!source) return { kind: 'repository-unavailable' };
    return { kind: 'found', detail: await detailOfSource(caller, source, all, only) };
  }

  const invalidLink = (message: string): LinkAnswer => ({
    kind: 'invalid-source',
    problems: [{ path: 'link', message }],
  });

  /** A private repository an owner or admin linked, read with the workspace's token, and connected. */
  async function connectPrivate(
    caller: Caller,
    { repository, ref, path }: { repository: string; ref: string | null; path: string },
  ): Promise<LinkAnswer> {
    const { workspaceId } = caller;
    const opening = await openPrivateByName(ports, workspaceId, repository);
    if (opening.kind !== 'opened') return unreadableAnswer(opening);
    const { own } = opening;
    let answer: Awaited<ReturnType<typeof readOwnList>>;
    let isDefault = false;
    try {
      if (path !== '') return invalidLink(PRIVATE_FOLDER);
      // Connected already, whatever its name was then: by its id, which GitHub gave with the name.
      const { sources } = await store.everything(workspaceId);
      const held = sources.find((each) => each.private && each.repositoryId === own.repositoryId);
      if (held) return await linked(caller, held.sourceId);
      answer = await readOwnList(own, ref, nowOf(ports));
      if (answer.kind === 'read' && ref !== null) {
        const found = await own.resolve(ref);
        isDefault = found.kind === 'resolved' && found.resolved.defaultBranch === ref;
      }
    } finally {
      await opening.close();
    }
    if (answer.kind === 'rate-limited') {
      ports.limits.reached(opening.installationId, answer.resetsAt);
    }
    if (answer.kind === 'invalid') {
      return { kind: 'invalid-source', problems: answer.problems };
    }
    if (answer.kind !== 'read') return unreadableAnswer(answer);
    const list = { ...answer.list, installationId: opening.installationId };
    const added = await store.insertSource(
      {
        ...{ workspaceId, sourceId: ports.ids.newId() },
        ...{ repository: list.repository, repositoryId: list.repositoryId },
        ...{ ref: isDefault ? null : ref, path: '', private: true },
        ...{ addedBy: caller.personId, addedAt: nowOf(ports), checkedAt: null },
      },
      list,
      sourcesMax(),
    );
    if (added.kind === 'full') return TOO_MANY_SOURCES;
    const { sourceId } = added;
    if (added.kind === 'inserted') {
      await waitedFor(ports.syncs.syncAdded({ workspaceId, sourceId }, caller.personId, list));
    }
    return linked(caller, sourceId);
  }

  /** What a link to something anyone can read leads to: a kept list, or a source of its own. */
  async function findPublic(
    caller: Caller,
    asked: { repository: string; ref: string | null; path: string },
  ): Promise<LinkAnswer> {
    const { workspaceId } = caller;
    const found = await catalog.lookUp(asked.repository, asked.ref, asked.path, askerOf(caller));
    if (found.kind === 'invalid') {
      return { kind: 'invalid-source', problems: found.problems };
    }
    if (found.kind === 'too-many-failed') {
      return { kind: 'github-limited', message: TOO_MANY_FAILED, resetsAt: found.resetsAt };
    }
    if (found.kind !== 'found') return unreadableAnswer(found);
    await waitedFor(found.synced);
    const list = keptListOf(found);
    if (list) {
      const { sources } = await everythingOf(ports, workspaceId, installedOnly);
      const source = sources.find(
        (each) => sourceKindOf(each) === 'list' && each.repositoryId === list.repositoryId,
      );
      return linked(caller, source?.sourceId ?? list.sourceId, found.name);
    }
    // A list that moved may not be read yet: then the time it was read says more than this lookup.
    const [stored] = await catalog.listings([{ ...publicKeyOf(found), names: [] }]);
    const addedAt = nowOf(ports);
    const added = await store.insertSource(
      {
        ...{ workspaceId, sourceId: ports.ids.newId(), repository: found.repository },
        ...publicKeyOf(found),
        ...{ private: false, addedBy: caller.personId, addedAt },
        checkedAt: stored?.commit === found.commit ? addedAt : null,
      },
      null,
      sourcesMax(),
    );
    if (added.kind === 'full') return TOO_MANY_LINKS;
    return linked(caller, added.sourceId);
  }

  /**
   * What a plugin that was read needs, of those the same source lists and the workspace lacks, by the
   * list as it is now; null when there is no such list any more. Only those plugins of it are read.
   */
  async function neededOf(
    all: Everything,
    source: StoredSource,
    name: string,
  ): Promise<string[] | null> {
    if (source.private) {
      const { commit } = source.listing;
      const read = (await store.privateReady(privateKeyOf(source), [name], commit)).get(name);
      return read ? toBeHad(read.summary.dependencies, source, all) : null;
    }
    const key = publicKeyOf(source);
    const [list] = await catalog.listings([{ ...key, names: [] }]);
    if (!list) return null;
    const found = (await catalog.ready(key, [name], list.commit)).get(name);
    const needed = found?.summary.dependencies ?? [];
    if (needed.length === 0) return [];
    const [part] = await catalog.listings([{ ...key, names: needed.map((each) => each.name) }]);
    if (!part) return null;
    const now = { ...source, listing: listingOfPublic(part) };
    const sources = all.sources.map((each) => (each.sourceId === source.sourceId ? now : each));
    return toBeHad(needed, now, { ...all, sources });
  }

  /**
   * Reads a plugin, then what it needs, and what those need, while asked to: it is ready once there
   * is a plan of it (`planOf`). Of a private source nothing is read: each is as its sync left it.
   */
  async function readAll(
    caller: Caller,
    { all, source }: { all: Everything; source: StoredSource },
    first: string,
    isAsked: () => boolean,
  ): Promise<PluginReading> {
    const taken = new Set([first]);
    const wanted = [first];
    for (let name = wanted.shift(); name !== undefined; name = wanted.shift()) {
      if (!isAsked()) return reading('reading');
      const read: PublicReading = source.private
        ? storedReading(source, name)
        : await catalog.read(publicKeyOf(source), name, askerOf(caller));
      if (read.state === 'refused') {
        // What another needs and cannot be had is missing from its plan, with why.
        if (name === first) return reading('refused', { problem: read.problem });
        continue;
      }
      if (read.state === 'waiting') return reading('waiting', { resumesAt: read.resumesAt });
      if (read.state !== 'ready') return reading(read.state);
      const needed = await neededOf(all, source, name);
      if (needed === null) return reading('reading');
      for (const each of needed) {
        if (taken.has(each) || taken.size > DEPENDENCIES_INSTALLED_MAX) continue;
        taken.add(each);
        wanted.push(each);
      }
    }
    return reading('ready');
  }

  return {
    async list(caller) {
      const [all, plugins, held] = await Promise.all([
        everythingOf(ports, caller.workspaceId, installedOnly),
        store.installedPlugins(caller.workspaceId),
        ports.installations.ofWorkspace(caller.workspaceId),
      ]);
      const byId = new Map(all.sources.map((each) => [each.sourceId, each]));
      const gitHub = held.length > 0 ? 'connected' : 'not_connected';
      return {
        canManage: mayManageConnections(caller.role),
        gitHub: ports.github === null ? 'not_configured' : gitHub,
        // A link shows only once a plugin of it is installed.
        sources: all.sources
          .filter(
            ({ sourceId, ...each }) =>
              sourceKindOf(each) !== 'link' ||
              all.installs.some((install) => install.sourceId === sourceId),
          )
          .map((each) => sourceView(each, all.installs, now())),
        plugins: all.installs.map((each) => summaryOf(each, byId.get(each.sourceId))),
        components: componentsOf(all, plugins),
      };
    },

    async available(caller) {
      const all = await everythingOf(ports, caller.workspaceId, allOfLists);
      const plugins: AvailablePlugin[] = [];
      for (const source of all.sources) {
        if (sourceKindOf(source) === 'link') continue;
        plugins.push(...(await availableOf(ports, caller, source, all.installs)));
      }
      return { plugins };
    },

    async lookUpLink(caller, link) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const asked = readLink(link);
      if (!asked.ok) return invalidLink(asked.message);
      const list = asked.ref === null ? keptListNamed(asked.repository) : null;
      if (list) {
        const { all, source } = await sourceNow(caller, list.sourceId);
        if (asked.path !== '' && source?.listing.commit === '') {
          return invalidLink(KEPT_LIST_UNREAD);
        }
        const own = source?.listing.marketplace.plugins.find(
          (each) => each.source.kind === 'path' && each.source.path === asked.path,
        );
        if (source && (asked.path === '' || own)) {
          const detail = await detailOfSource(caller, source, all, own?.name ?? null);
          return { kind: 'found', detail };
        }
      }
      // One the workspace covers as private is read with its token. Any other as anyone could.
      const isCovered = await coversPrivate(ports, caller.workspaceId, asked.repository);
      if (isCovered) return connectPrivate(caller, asked);
      const found = await findPublic(caller, asked);
      return found.kind === 'repository-not-found' ? connectPrivate(caller, asked) : found;
    },

    async source(caller, sourceId) {
      const { all, source } = await sourceNow(caller, sourceId);
      if (!source) return { kind: 'source-not-found' };
      return { kind: 'found', detail: await detailOfSource(caller, source, all) };
    },

    async read(caller, sourceId, name) {
      // A page asks again every few seconds: no more of the list is read than this plugin.
      const { all, source } = await sourceNow(caller, sourceId, someOf(sourceId, [name]));
      if (!source) return { kind: 'source-not-found' };
      if (!mayReadSource(caller.role, source)) return { kind: 'not-allowed' };
      if (!entryOf(source.listing.marketplace, name)) return { kind: 'plugin-not-found' };
      // Past the wait the page asks again: nothing new is started for one that does not.
      let isAsked = true;
      const read = readAll(caller, { all, source }, name, () => isAsked);
      const answer = await Promise.race([read, ports.wait(READ_WAIT_MS).then(() => null)]);
      isAsked = false;
      if (answer === null) read.catch(() => {});
      return { kind: 'read', reading: answer ?? reading('reading') };
    },

    async syncSource(caller, sourceId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const before = await sourceNow(caller, sourceId, someOf(sourceId, []));
      if (!before.source) return { kind: 'source-not-found' };
      const { repository } = before.source;
      const syncing: Promise<SyncAnswer> = before.source.private
        ? ports.syncs.refresh(privateKeyOf(before.source), caller.personId)
        : catalog.refresh({ ...publicKeyOf(before.source), repository }, askerOf(caller));
      const answer = await waitedFor(syncing);
      if (answer?.kind === 'invalid') {
        return { kind: 'invalid-source', problems: answer.problems };
      }
      if (answer?.kind === 'failed') return unreadableAnswer(answer.failure);
      const { all, source } = await sourceNow(caller, sourceId, someOf(sourceId, []));
      if (!source) return { kind: 'source-not-found' };
      return { kind: 'synced', source: sourceView(source, all.installs, now()) };
    },

    async removeSource(caller, sourceId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      switch (await store.removePrivateSource(caller.workspaceId, sourceId)) {
        case 'removed':
          return { kind: 'removed' };
        case 'not_found':
          return { kind: 'source-not-found' };
        case 'in_use': {
          const installs = await store.installs(caller.workspaceId);
          return {
            kind: 'in-use',
            plugins: named(installs.filter((each) => each.sourceId === sourceId)),
          };
        }
      }
    },

    async preview(caller, sourceId, name) {
      const { all, source } = await sourceNow(caller, sourceId);
      if (!source) return { kind: 'source-not-found' };
      if (!mayReadSource(caller.role, source)) return { kind: 'not-allowed' };
      if (!entryOf(source.listing.marketplace, name)) return { kind: 'plugin-not-found' };
      const plan = await planOf(ports, source, all, name);
      if (plan.kind === 'moved') return { kind: 'not-read' };
      if (plan.kind !== 'planned') return plan;
      const install = all.installs.find((each) => each.sourceId === sourceId && each.name === name);
      return {
        kind: 'read',
        preview: {
          ...previewOf(caller, source, all, name, plan),
          installId: install?.installId ?? null,
          installedCommit: install?.commit ?? null,
        },
      };
    },

    async install(caller, sourceId, name, approval) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const { all, source } = await sourceNow(caller, sourceId);
      if (!source) return { kind: 'source-not-found' };
      if (!entryOf(source.listing.marketplace, name)) return { kind: 'plugin-not-found' };
      const installed = all.installs.some(
        (each) => each.sourceId === sourceId && each.name === name,
      );
      if (installed) return { kind: 'already-installed' };
      const plan = await planOf(ports, source, all, name, approval);
      if (plan.kind !== 'planned') return plan;
      const installs = plan.plugins.map((each) => installOf(ports, caller, source, each));
      const privateList = privateListOf(source);
      switch (
        await store.insertInstalls(installs, {
          source: sourceKindOf(source) === 'list' ? newSourceOf(source, caller, ports) : null,
          privateList,
          relies: plan.relies,
          most: INSTALLED_MAX,
        })
      ) {
        case 'inserted':
          return {
            kind: 'installed',
            installed: installs.map((each) => summaryOf(each, source)),
            missing: plan.missing,
          };
        case 'already_installed':
          return { kind: 'already-installed' };
        case 'changed':
          return { kind: 'moved' };
        case 'full':
          return TOO_MANY_PLUGINS;
      }
    },

    async plugin(caller, installId) {
      const install = await store.approved(caller.workspaceId, installId);
      if (!install) return { kind: 'plugin-not-found' };
      // Of its list, it and what it needs.
      const needed = install.plugin.dependencies.map(({ name }) => name);
      const partOf = someOf(install.sourceId, needed);
      const all = await everythingOf(ports, caller.workspaceId, partOf);
      const found = installAndSource(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { source } = found;
      const files = await filesOfInstall(ports, install);
      const canManage = mayManageConnections(caller.role);
      return { kind: 'found', plugin: detailOf(install, files, source, all, canManage) };
    },

    async previewUpdate(caller, installId) {
      const all = await ofInstall(caller, installId);
      const found = all && installAndSource(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { install, source } = found;
      if (!mayReadSource(caller.role, source)) return { kind: 'not-allowed' };
      if (!entryOf(source.listing.marketplace, install.name)) return { kind: 'unlisted' };
      const plan = await planOf(ports, source, all, install.name);
      if (plan.kind === 'moved') return { kind: 'not-read' };
      if (plan.kind !== 'planned') return plan;
      const [next] = plan.plugins;
      if (!next) throw new Error('A plan of no plugin.');
      const was = await store.approved(caller.workspaceId, installId);
      if (!was) return { kind: 'plugin-not-found' };
      const files = await filesOfInstall(ports, was);
      const before = asApproved(was, files);
      return {
        kind: 'read',
        preview: {
          ...previewOf(caller, source, all, install.name, plan),
          installId,
          from: was.commit,
          to: next.commit,
          changes: {
            ...changesBetween(before, next),
            carried: carriedChanges(before, next),
          },
        },
      };
    },

    async update(caller, installId, approval) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const all = await ofInstall(caller, installId);
      const found = all && installAndSource(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { install, source } = found;
      if (!entryOf(source.listing.marketplace, install.name)) return { kind: 'unlisted' };
      const plan = await planOf(ports, source, all, install.name, approval);
      if (plan.kind !== 'planned') return plan;
      const [next, ...newlyNeeded] = plan.plugins;
      if (!next) throw new Error('A plan of no plugin.');
      const updated = installOf(ports, caller, source, next, installId);
      const added = newlyNeeded.map((each) => installOf(ports, caller, source, each));
      const written = await store.replaceInstall(updated, added, {
        fromCommit: install.commit,
        privateList: privateListOf(source),
        relies: plan.relies,
        most: INSTALLED_MAX,
      });
      if (written === 'changed') return { kind: 'moved' };
      if (written === 'full') return TOO_MANY_PLUGINS;
      return {
        kind: 'updated',
        updated: [summaryOf(updated, source)],
        added: added.map((each) => summaryOf(each, source)),
        missing: plan.missing,
      };
    },

    async remove(caller, installId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const all = await everythingOf(ports, caller.workspaceId, installedOnly);
      const install = all.installs.find((each) => each.installId === installId);
      if (!install) return { kind: 'plugin-not-found' };
      const needing = (installs: readonly PluginInstall[]) =>
        neededBy(install, { sources: all.sources, installs });
      // Asked as it goes, of what is installed then: an install that needs it may be under way.
      let needed: PluginInstall[] = [];
      const removed = await store.removeInstall(caller.workspaceId, installId, (installs) => {
        needed = needing(installs);
        return needed.length > 0;
      });
      if (removed === 'needed') return { kind: 'needed', plugins: named(needed) };
      return removed === 'removed' ? { kind: 'removed' } : { kind: 'plugin-not-found' };
    },
  };
}

/**
 * Every plugin installed for a workspace, in their names' order, each read only when a run's start
 * asks for it: the list's entry it was approved with, and its stored files, wherever they
 * live. Nothing is asked of GitHub, and no source is read: what a later sync found changes
 * nothing. One whose files are not stored has none, which whoever hands them to a run says.
 */
export async function installedPlugins(
  ports: {
    store: Pick<PluginStore, 'installs' | 'approved' | 'privateFiles'>;
    catalog: Pick<PublicPluginCatalog, 'files'>;
  },
  workspaceId: string,
): Promise<InstalledForRun[]> {
  const installs = await ports.store.installs(workspaceId);
  return installs.map((install) => {
    const { installId, name, repository, marketplaceRepository, forRunDigest: digest } = install;
    return {
      ...{ installId, name, repository, marketplaceRepository, forRunDigest: digest },
      carried: install.carried,
      async read() {
        // Removed this moment, it has none; updated this moment, it is not what was listed.
        const approved = await ports.store.approved(workspaceId, installId);
        if (approved?.forRunDigest !== digest) return null;
        const files = await filesOfInstall(ports, approved);
        return files && { plugin: approved.plugin, entry: approved.entry, files };
      },
    };
  });
}
