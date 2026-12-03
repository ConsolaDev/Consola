import { entryDigest, forRunDigest, forRunShown } from '@consola/factory-spec';
import type {
  MarketplaceEntry,
  Plugin,
  PluginFiles,
  PluginForRun,
  PluginMcpServer,
  PluginProblem,
} from '@consola/factory-spec';
import type { Caller } from '../domain/caller.js';
import { mayManageConnections } from '../domain/connections.js';
import { folderKey, NEVER_SYNCED } from '../../shared/pluginSync.js';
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
  PRIVATE_SOURCES_MAX,
  mayReadSource,
  neededBy,
  NOT_COVERED,
  NOT_READ_YET,
  readRepository,
  REVIEW_BYTES_MAX,
  serverHostsOf,
  shownSync,
  sourceKindOf,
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
  StoredSource,
} from '../domain/plugins.js';
import type {
  InstalledForRun,
  KeptSource,
  PluginStore,
  PrivateKey,
  PublicListing,
  PublicPluginCatalog,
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
 * A workspace's agent plugins (CON-268): the marketplaces it added and the plugins installed from
 * them. Every member reads; only owners and admins change anything (`mayManageConnections`). A use
 * case answers in the order it checks: the caller's role (a member is refused before anything is
 * read), the marketplace or the install, what was sent, then what is stored.
 *
 * Only a marketplace's sync reads GitHub: as an owner or admin adds it or presses Refresh, and on
 * its own (`pluginSync.ts`, and the public plugin catalog's for a public one). Everything else reads
 * what the syncs stored: a public marketplace's listing and plugins from the catalog every workspace
 * shares, a private one's from the workspace's own tables. A person's add or Refresh waits for its
 * sync a while (`SYNC_WAIT_MS`), then answers how it stands, and the sync goes on.
 *
 * What is installed is exactly what a person saw: a preview names every plugin with its commit, and
 * the marketplace's own, and an install or update is of exactly those, with the marketplace's entry
 * as it was then, or writes nothing (`moved`). Every text is untrusted, and none is logged.
 */

/** How long a person's add or Refresh waits for its sync before it answers how it stands. */
export const SYNC_WAIT_MS = 20_000;

/** What the plugins' use cases need. */
export type PluginPorts = RepositoryAccessPorts & {
  store: PluginStore;
  catalog: PublicPluginCatalog;
  syncs: PluginSyncs;
  ids: Ids;
  /** Resolves after `ms`: how long a person's add or Refresh waits for its sync. */
  wait: (ms: number) => Promise<void>;
};

type Everything = { sources: StoredSource[]; installs: PluginInstall[] };

const nowOf = (ports: { clock: { nowSeconds(): number } }): string =>
  new Date(ports.clock.nowSeconds() * 1000).toISOString();

const publicKeyOf = (source: { repositoryId: number; ref: string | null }) => ({
  repositoryId: source.repositoryId,
  ref: source.ref,
});

const privateKeyOf = (source: PrivateKey): PrivateKey => ({
  workspaceId: source.workspaceId,
  sourceId: source.sourceId,
});

/** What an approval of a private marketplace's plugins is held to: its list, at the commit shown. */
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
    problems: listing.problems,
    entries,
    sync: listing.sync,
  };
}

/** A listing the catalog does not hold (yet): nothing listed, and a sync to come. */
function noListing(kept: KeptSource): Listing {
  return {
    commit: '',
    readAt: kept.addedAt,
    marketplace: { name: kept.repository, description: '', plugins: [] },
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

function sourceView(source: StoredSource, now: number): PluginSourceView {
  const { listing, isLost } = source;
  const synced = shownSync(listing.sync, now);
  // Known from what is stored before a sync says so, when GitHub was disconnected.
  const isLostUnsaid = isLost && (synced.state === 'ok' || synced.state === 'waiting');
  const sync: SyncFacts = isLostUnsaid
    ? { ...synced, state: 'failed', problem: NOT_COVERED }
    : synced;
  const { plugins } = listing.marketplace;
  const isWaiting = sync.state === 'waiting';
  const kind = sourceKindOf(source);
  const read = () => plugins.filter(({ name }) => entryStateOf(source, name) !== undefined).length;
  return {
    sourceId: source.sourceId,
    kind,
    repository: source.repository,
    ...(source.ref === null ? {} : { ref: source.ref }),
    title: listing.marketplace.name,
    description: listing.marketplace.description,
    pluginCount: plugins.length,
    readCount: kind === 'private' ? read() : null,
    problems: listing.problems,
    syncState: sync.state === 'waiting' ? 'failed' : sync.state,
    syncWaiting: isWaiting,
    syncedAt: kind === 'private' ? sync.syncedAt : listing.commit === '' ? null : listing.readAt,
    syncProblem: sync.problem,
    nextSyncAt: sync.state === 'syncing' ? null : sync.nextSyncAt,
  };
}

type Listed = Omit<AvailablePlugin, 'counts' | 'serverHosts'>;

/** A source's plugins, in its own order, as any member is shown them. */
function entriesOf(source: StoredSource, installs: readonly PluginInstall[]): Listed[] {
  const { sourceId } = source;
  const installed = new Map(
    installs
      .filter((each) => each.sourceId === sourceId)
      .map((each) => [each.name, each.installId]),
  );
  const { plugins } = source.listing.marketplace;
  return plugins.map((entry) => {
    const { name, displayName, description, version, category, keywords, author } = entry;
    const state = entryStateOf(source, name);
    return {
      sourceId,
      name,
      title: titleOf({ name, displayName }),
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
    source: source.listing.marketplace.name,
    path: install.path,
    listRepository: install.marketplaceRepository,
    uncheckedCommit: uncheckedCommitOf(install),
    given: given.state,
    notGiven: given.notGiven,
    dependencies: dependenciesOf(plugin, source, all),
    neededBy: named(neededBy(install, all)),
    problemList: plugin.problems,
  };
}

function componentsOf(all: Everything, plugins: ReadonlyMap<string, Plugin>): PluginComponents {
  const titles = new Map(all.sources.map((each) => [each.sourceId, each.listing.marketplace.name]));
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

type Inside = Pick<AvailablePlugin, 'counts' | 'serverHosts'>;

/**
 * What is inside a marketplace's ready plugins, by their names: a few facts of each, from what its
 * last sync read of it, with no file. A plugin that another sync changed after `marketplace` was
 * read is left out, so nothing is said of a commit other than the one shown.
 */
async function insidesOf(
  ports: Pick<PluginPorts, 'store' | 'catalog'>,
  source: StoredSource,
): Promise<Map<string, Inside>> {
  const { commit: listCommit, marketplace: list } = source.listing;
  const wanted = list.plugins.flatMap(({ name }) => {
    const state = entryStateOf(source, name);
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
      insides.set(name, { counts: countsOf(summary), serverHosts: serverHostsOf(summary) });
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
  return entriesOf(source, installs).map((entry) => ({
    ...entry,
    ...(insides.get(entry.name) ?? { counts: null, serverHosts: [] }),
  }));
}

const reading = (
  state: PluginReading['state'],
  more: Partial<Omit<PluginReading, 'state'>> = {},
): PluginReading => ({ state, problem: null, resumesAt: null, ...more });

/** How a stored plugin stands, for a page that asks for it to be read. */
function storedReading(source: StoredSource, name: string): PluginReading {
  const state = entryStateOf(source, name);
  if (state?.state === 'ready') return reading('ready');
  if (state?.state === 'refused') return reading('refused', { problem: state.problem });
  const { sync } = source.listing;
  return sync.state === 'syncing'
    ? reading('reading')
    : reading('waiting', { resumesAt: sync.nextSyncAt });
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

const TOO_MANY_SOURCES = {
  kind: 'invalid-source' as const,
  problems: [
    {
      path: 'link',
      message: `A workspace has at most ${PRIVATE_SOURCES_MAX} private sources: remove one first.`,
    },
  ],
};

/**
 * What a plugin installed or approved now would hold, as its marketplace's syncs stored it. Only as
 * many bytes of texts are read as there is room for in one review: `room` is what is left of it.
 */
async function plannedOf(
  ports: PluginPorts,
  source: StoredSource,
  names: readonly string[],
  room: { bytes: number },
): Promise<Map<string, Omit<PlannedPlugin, 'neededBy'> | Refusal>> {
  const answers = new Map<string, Omit<PlannedPlugin, 'neededBy'> | Refusal>();
  const wanted: string[] = [];
  for (const name of names) {
    const state = entryStateOf(source, name);
    if (state === undefined) answers.set(name, { kind: 'not-read' });
    else if (state.state === 'refused') answers.set(name, invalidPlugin(state.problem));
    else wanted.push(name);
  }
  if (wanted.length === 0) return answers;
  // Where each led and what was read of it come together, of one sync and of this very reading of
  // the list. A sync since `marketplace` was read answers none that could be of two.
  const { commit: listCommit } = source.listing;
  const ready: ReadonlyMap<string, ReadyEntry> = source.private
    ? await ports.store.privateReady(privateKeyOf(source), wanted, listCommit)
    : publicReady(await ports.catalog.ready(publicKeyOf(source), wanted, listCommit));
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
 * Everything installing `first` brings: it, then the plugins it needs that the same marketplace
 * lists and its last sync stored, and the workspace does not have, and what those need in turn;
 * and the ones that cannot be had, with why. With an approval, it is exactly what was approved or
 * `moved`: of the same reading of the marketplace, with no plugin more, none fewer and none at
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
  const main = (await plannedOf(ports, source, [first], room)).get(first);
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
    const answers = await plannedOf(ports, source, [...asked.keys()], room);
    level = [];
    for (const [name, by] of asked) {
      const answer = answers.get(name) ?? { kind: 'not-read' as const };
      if ('kind' in answer) {
        const message =
          answer.kind === 'invalid-plugin'
            ? (answer.problems[0]?.message ?? 'It could not be read.')
            : NOT_READ_YET;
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
    uncheckedCommit: uncheckedCommitOf(planned),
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
    source: source.listing.marketplace.name,
    listRepository: source.repository,
    listCommit: source.listing.commit,
    canManage: mayManageConnections(caller.role),
    name,
    title: plugins[0]?.title ?? name,
    plugins,
    missing: plan.missing,
  };
}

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

/** A workspace's marketplaces with their listings, wherever those are stored, and its installs. */
async function everythingOf(
  ports: Pick<PluginPorts, 'store' | 'github' | 'installations'> & {
    catalog: Pick<PublicPluginCatalog, 'listings' | 'offered'>;
  },
  workspaceId: string,
): Promise<Everything> {
  const { sources: kept, installs } = await ports.store.everything(workspaceId);
  // What the workspace holds of GitHub now: none when this server has no GitHub App.
  const asksHeld = ports.github !== null && kept.some((each) => each.private);
  const held = asksHeld ? await ports.installations.ofWorkspace(workspaceId) : [];
  const heldIds = held.map((each) => each.id);
  const publicKeys = kept.filter((each) => !each.private).map(publicKeyOf);
  const listings = await ports.catalog.listings(publicKeys);
  // A private marketplace's entries of public repositories, like a public one's, are offered only
  // while those are public.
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
      Object.entries(listing.entries).filter(
        ([, entry]) =>
          entry.state !== 'ready' || entry.home === 'private' || isOffered.has(folderKey(entry)),
      ),
    ),
  });
  const sources = kept.map((each): StoredSource => {
    if (each.private) {
      const listing = each.listing ?? noListing(each);
      const isLost = listing.access !== undefined && isAccessLost(listing.access, heldIds);
      return { ...each, listing: offeredOf(listing), isLost };
    }
    const found = listings.find(
      (listing) => listing.repositoryId === each.repositoryId && listing.ref === each.ref,
    );
    if (!found) return { ...each, listing: noListing(each), isLost: false };
    // Its name is the one its repository has now.
    const listing = listingOfPublic(found);
    return { ...each, repository: found.repository, listing, isLost: false };
  });
  return { sources, installs };
}

const GITHUB_LIMITED =
  'Consola can read only so much from GitHub an hour, and that is used up for now.';

/** What a read GitHub, or a share of it, stopped answers. */
function unreadableAnswer(failure: Unreadable) {
  switch (failure.kind) {
    case 'not-found':
      return { kind: 'repository-not-found' } as const;
    case 'unavailable':
      return { kind: 'repository-unavailable' } as const;
    case 'rate-limited': {
      const { resetsAt } = failure;
      return { kind: 'github-limited', message: GITHUB_LIMITED, resetsAt } as const;
    }
  }
}

/** An install of the workspace and the marketplace it came from, which stays while it is installed. */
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

  /** A sync, waited for a while: what it did, or null when it goes on after the answer. */
  const waitedFor = <T>(sync: Promise<T>): Promise<T | null> =>
    Promise.race([sync, ports.wait(SYNC_WAIT_MS).then(() => null)]);

  const sourceNow = async (caller: Caller, sourceId: string) => {
    const all = await everythingOf(ports, caller.workspaceId);
    const source = all.sources.find((each) => each.sourceId === sourceId);
    return { all, source };
  };

  const detailOfSource = async (caller: Caller, source: StoredSource, all: Everything) => ({
    canManage: mayManageConnections(caller.role),
    source: sourceView(source, now()),
    plugins: await availableOf(ports, caller, source, all.installs),
  });

  /** A private repository an owner or admin named, read with the workspace's token, and added. */
  async function addPrivate(caller: Caller, repository: string, ref: string | null) {
    const opening = await openPrivateByName(ports, caller.workspaceId, repository);
    if (opening.kind !== 'opened') return unreadableAnswer(opening);
    let answer: Awaited<ReturnType<typeof readOwnList>>;
    try {
      answer = await readOwnList(opening.own, ref, nowOf(ports));
    } finally {
      await opening.close();
    }
    if (answer.kind === 'rate-limited') {
      ports.limits.reached(opening.installationId, answer.resetsAt);
    }
    if (answer.kind === 'invalid') {
      return { kind: 'invalid-source', problems: answer.problems } as const;
    }
    if (answer.kind !== 'read') return unreadableAnswer(answer);
    const list = { ...answer.list, installationId: opening.installationId };
    const key = { workspaceId: caller.workspaceId, sourceId: ports.ids.newId() };
    const inserted = await store.insertSource(
      {
        ...key,
        repository: list.repository,
        repositoryId: list.repositoryId,
        ref,
        private: true,
        addedBy: caller.personId,
        addedAt: nowOf(ports),
      },
      list,
      PRIVATE_SOURCES_MAX,
    );
    if (inserted === 'exists') return { kind: 'exists' } as const;
    if (inserted === 'full') return TOO_MANY_SOURCES;
    await waitedFor(ports.syncs.syncAdded(key, list));
    return { kind: 'added', sourceId: key.sourceId } as const;
  }

  /** A repository anyone can read: the catalog's, for every workspace, and added. */
  async function addPublic(caller: Caller, repository: string, ref: string | null) {
    const opened = await catalog.open(repository, ref, caller.workspaceId);
    switch (opened.kind) {
      case 'opened':
        break;
      case 'invalid':
        return { kind: 'invalid-source', problems: opened.problems } as const;
      case 'not-found':
      case 'unavailable':
      case 'rate-limited':
        return unreadableAnswer(opened);
    }
    const sourceId = ports.ids.newId();
    const inserted = await store.insertSource(
      {
        workspaceId: caller.workspaceId,
        sourceId,
        repository: opened.repository,
        repositoryId: opened.repositoryId,
        ref,
        private: false,
        addedBy: caller.personId,
        addedAt: nowOf(ports),
      },
      null,
      PRIVATE_SOURCES_MAX,
    );
    if (inserted === 'exists') return { kind: 'exists' } as const;
    if (inserted === 'full') return TOO_MANY_SOURCES;
    await waitedFor(opened.synced);
    return { kind: 'added', sourceId } as const;
  }

  return {
    async list(caller) {
      const [all, plugins, held] = await Promise.all([
        everythingOf(ports, caller.workspaceId),
        store.installedPlugins(caller.workspaceId),
        ports.installations.ofWorkspace(caller.workspaceId),
      ]);
      const byId = new Map(all.sources.map((each) => [each.sourceId, each]));
      const gitHub = held.length > 0 ? 'connected' : 'not_connected';
      return {
        canManage: mayManageConnections(caller.role),
        gitHub: ports.github === null ? 'not_configured' : gitHub,
        sources: all.sources.map((each) => sourceView(each, now())),
        plugins: all.installs.map((each) => summaryOf(each, byId.get(each.sourceId))),
        components: componentsOf(all, plugins),
      };
    },

    async available(caller) {
      const all = await everythingOf(ports, caller.workspaceId);
      const plugins: AvailablePlugin[] = [];
      for (const source of all.sources) {
        plugins.push(...(await availableOf(ports, caller, source, all.installs)));
      }
      return { plugins };
    },

    async lookUpLink(caller, link) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const repository = readRepository(link);
      if (repository === null) {
        const message = 'Enter a GitHub repository, like `sprocket/agent-plugins`.';
        return { kind: 'invalid-source', problems: [{ path: 'link', message }] };
      }
      // One the workspace covers as private is read with its token. Any other as anyone could.
      const isCovered = await coversPrivate(ports, caller.workspaceId, repository);
      let added = isCovered
        ? await addPrivate(caller, repository, null)
        : await addPublic(caller, repository, null);
      if (!isCovered && added.kind === 'repository-not-found') {
        added = await addPrivate(caller, repository, null);
      }
      if (added.kind !== 'added' && added.kind !== 'exists') return added;
      const all = await everythingOf(ports, caller.workspaceId);
      const source = all.sources.find(
        (each) =>
          (added.kind === 'added' && each.sourceId === added.sourceId) ||
          each.repository.toLowerCase() === repository.toLowerCase(),
      );
      if (!source) return { kind: 'repository-unavailable' };
      return { kind: 'found', detail: await detailOfSource(caller, source, all) };
    },

    async source(caller, sourceId) {
      const { all, source } = await sourceNow(caller, sourceId);
      if (!source) return { kind: 'source-not-found' };
      return { kind: 'found', detail: await detailOfSource(caller, source, all) };
    },

    async read(caller, sourceId, name) {
      const { source } = await sourceNow(caller, sourceId);
      if (!source) return { kind: 'source-not-found' };
      if (!mayReadSource(caller.role, source)) return { kind: 'not-allowed' };
      if (!entryOf(source.listing.marketplace, name)) return { kind: 'plugin-not-found' };
      return { kind: 'read', reading: storedReading(source, name) };
    },

    async syncSource(caller, sourceId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const before = await sourceNow(caller, sourceId);
      if (!before.source) return { kind: 'source-not-found' };
      const { workspaceId } = caller;
      const { repository } = before.source;
      const syncing: Promise<SyncAnswer> = before.source.private
        ? ports.syncs.refresh(privateKeyOf(before.source))
        : catalog.refresh({ ...publicKeyOf(before.source), repository }, workspaceId);
      const answer = await waitedFor(syncing);
      if (answer?.kind === 'invalid') {
        return { kind: 'invalid-source', problems: answer.problems };
      }
      if (answer?.kind === 'failed') return unreadableAnswer(answer.failure);
      const { source } = await sourceNow(caller, sourceId);
      if (!source) return { kind: 'source-not-found' };
      return { kind: 'synced', source: sourceView(source, now()) };
    },

    async removeSource(caller, sourceId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      switch (await store.removeSource(caller.workspaceId, sourceId)) {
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
      const all = await everythingOf(ports, caller.workspaceId);
      const found = installAndSource(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { source } = found;
      const install = await store.approved(caller.workspaceId, installId);
      if (!install) return { kind: 'plugin-not-found' };
      const files = await filesOfInstall(ports, install);
      const canManage = mayManageConnections(caller.role);
      return { kind: 'found', plugin: detailOf(install, files, source, all, canManage) };
    },

    async previewUpdate(caller, installId) {
      const all = await everythingOf(ports, caller.workspaceId);
      const found = installAndSource(all, installId);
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
      const all = await everythingOf(ports, caller.workspaceId);
      const found = installAndSource(all, installId);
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
      const all = await everythingOf(ports, caller.workspaceId);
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
 * asks for it: the marketplace's entry it was approved with, and its stored files, wherever they
 * live. Nothing is asked of GitHub, and no marketplace is read: what a later sync found changes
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
