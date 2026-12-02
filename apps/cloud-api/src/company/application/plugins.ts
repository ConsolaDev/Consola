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
import { sameRepository } from '../../shared/pluginPlace.js';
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
  MARKETPLACES_MAX,
  mayReadMarketplace,
  neededBy,
  NOT_COVERED,
  NOT_SYNCED_YET,
  readRef,
  readRepository,
  REVIEW_BYTES_MAX,
  serverHostsOf,
  shownSync,
  SUGGESTED_MARKETPLACES,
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
  StoredMarketplace,
} from '../domain/plugins.js';
import type {
  InstalledForRun,
  KeptMarketplace,
  PluginStore,
  PrivateKey,
  PublicListing,
  PublicPluginCatalog,
  SyncAnswer,
} from './pluginPorts.js';
import { coversPrivate, openPrivateByName } from './pluginRepositories.js';
import type { RepositoryAccessPorts } from './pluginRepositories.js';
import { readOwnList } from './pluginSync.js';
import type { PluginSyncs } from './pluginSync.js';
import type {
  AvailablePlugin,
  DependencyView,
  MarketplaceDetail,
  MarketplaceEntryView,
  MarketplaceView,
  MissingPlugin,
  NamedInstall,
  PluginApproval,
  PluginComponents,
  PluginDetail,
  PluginParts,
  Plugins,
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

type Everything = { marketplaces: StoredMarketplace[]; installs: PluginInstall[] };

const nowOf = (ports: { clock: { nowSeconds(): number } }): string =>
  new Date(ports.clock.nowSeconds() * 1000).toISOString();

const publicKeyOf = (marketplace: { repositoryId: number; ref: string | null }) => ({
  repositoryId: marketplace.repositoryId,
  ref: marketplace.ref,
});

const privateKeyOf = (marketplace: PrivateKey): PrivateKey => ({
  workspaceId: marketplace.workspaceId,
  marketplaceId: marketplace.marketplaceId,
});

/** What an approval of a private marketplace's plugins is held to: its list, at the commit shown. */
const privateListOf = (marketplace: StoredMarketplace) =>
  marketplace.private
    ? { key: privateKeyOf(marketplace), commit: marketplace.listing.commit }
    : null;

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
function noListing(kept: KeptMarketplace): Listing {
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

function summaryOf(
  install: PluginInstall,
  marketplace: StoredMarketplace | undefined,
): PluginSummary {
  const { facts } = install;
  return {
    installId: install.installId,
    name: install.name,
    title: titleOf({ name: install.name, displayName: facts.displayName }),
    description: facts.description,
    ...(facts.version === undefined ? {} : { version: facts.version }),
    marketplaceId: install.marketplaceId,
    repository: install.repository,
    commit: install.commit,
    installedAt: install.installedAt,
    installedBy: install.installedBy,
    updateAvailable: updateOf(install, marketplace),
    counts: facts.counts,
    problems: facts.problems,
  };
}

function marketplaceView(marketplace: StoredMarketplace, now: number): MarketplaceView {
  const { listing, isLost } = marketplace;
  const synced = shownSync(listing.sync, now);
  // Known from what is stored before a sync says so, when GitHub was disconnected.
  const isLostUnsaid = isLost && (synced.state === 'ok' || synced.state === 'waiting');
  const sync: SyncFacts = isLostUnsaid
    ? { ...synced, state: 'failed', problem: NOT_COVERED }
    : synced;
  const { plugins } = listing.marketplace;
  const isWaiting = sync.state === 'waiting';
  return {
    marketplaceId: marketplace.marketplaceId,
    repository: marketplace.repository,
    ...(marketplace.ref === null ? {} : { ref: marketplace.ref }),
    title: listing.marketplace.name,
    description: listing.marketplace.description,
    visibility: marketplace.private ? 'private' : 'public',
    commit: listing.commit,
    readAt: listing.readAt,
    pluginCount: plugins.length,
    readCount: plugins.filter(({ name }) => entryStateOf(marketplace, name) !== undefined).length,
    problems: listing.problems,
    syncState: sync.state === 'waiting' ? 'failed' : sync.state,
    syncWaiting: isWaiting,
    syncedAt: sync.syncedAt,
    syncedCommit: sync.syncedCommit,
    syncProblem: sync.problem,
    nextSyncAt: sync.state === 'syncing' ? null : sync.nextSyncAt,
  };
}

/** A marketplace's plugins, in its own order, as any member is shown them. */
function entriesOf(
  marketplace: StoredMarketplace,
  installs: readonly PluginInstall[],
): MarketplaceEntryView[] {
  const installed = new Map(
    installs
      .filter((each) => each.marketplaceId === marketplace.marketplaceId)
      .map((each) => [each.name, each.installId]),
  );
  const { plugins } = marketplace.listing.marketplace;
  return plugins.map(({ manifest: _manifest, displayName, homepage, ...entry }) => {
    const address = webAddress(homepage);
    const state = entryStateOf(marketplace, entry.name);
    return {
      ...entry,
      title: titleOf({ name: entry.name, displayName }),
      ...(address === undefined ? {} : { homepage: address }),
      installId: installed.get(entry.name) ?? null,
      state: state?.state ?? 'pending',
      commit: state?.commit ?? null,
      problem: state?.state === 'refused' ? state.problem : null,
    };
  });
}

function marketplaceDetail(
  marketplace: StoredMarketplace,
  installs: readonly PluginInstall[],
  canManage: boolean,
  now: number,
): MarketplaceDetail {
  const { owner } = marketplace.listing.marketplace;
  return {
    ...marketplaceView(marketplace, now),
    canManage,
    ...(owner === undefined ? {} : { owner }),
    entries: entriesOf(marketplace, installs),
  };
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

function dependenciesOf(
  plugin: Plugin,
  marketplace: StoredMarketplace,
  all: Everything,
): DependencyView[] {
  return plugin.dependencies.map((needed) => {
    const state = dependencyState(needed, marketplace, all);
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
  marketplace: StoredMarketplace,
  all: Everything,
  canManage: boolean,
): PluginDetail {
  const { plugin } = install;
  const given = givenOf(install, files);
  return {
    ...summaryOf(install, marketplace),
    ...aboutOf(plugin),
    ...partsOf(plugin, files ?? NO_FILES),
    canManage,
    marketplace: marketplace.listing.marketplace.name,
    path: install.path,
    marketplaceRepository: install.marketplaceRepository,
    uncheckedCommit: uncheckedCommitOf(install),
    given: given.state,
    notGiven: given.notGiven,
    dependencies: dependenciesOf(plugin, marketplace, all),
    neededBy: named(neededBy(install, all)),
    problemList: plugin.problems,
  };
}

function componentsOf(all: Everything, plugins: ReadonlyMap<string, Plugin>): PluginComponents {
  const titles = new Map(
    all.marketplaces.map((each) => [each.marketplaceId, each.listing.marketplace.name]),
  );
  const components: PluginComponents = {
    skills: [],
    mcpServers: [],
    agents: [],
    commands: [],
    hooks: [],
  };
  for (const { installId, marketplaceId, name } of all.installs) {
    const plugin = plugins.get(installId);
    if (!plugin) continue;
    const from = {
      installId,
      plugin: titleOf({ name, displayName: plugin.displayName }),
      marketplace: titles.get(marketplaceId) ?? '',
    };
    for (const { files: _files, ...skill } of plugin.skills) {
      components.skills.push({ ...from, ...skill });
    }
    for (const server of plugin.mcpServers) {
      components.mcpServers.push({ ...from, ...mcpFacts(server) });
    }
    for (const agent of plugin.agents) components.agents.push({ ...from, ...agent });
    for (const command of plugin.commands) components.commands.push({ ...from, ...command });
    for (const hook of plugin.hooks) components.hooks.push({ ...from, ...hook });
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
  marketplace: StoredMarketplace,
): Promise<Map<string, Inside>> {
  const { commit: listCommit, marketplace: list } = marketplace.listing;
  const wanted = list.plugins.flatMap(({ name }) => {
    const state = entryStateOf(marketplace, name);
    return state?.state === 'ready' ? [{ name, key: folderKey(state), digest: state.digest }] : [];
  });
  const insides = new Map<string, Inside>();
  for (let at = 0; at < wanted.length; at += INSIDES_PER_READ) {
    const batch = wanted.slice(at, at + INSIDES_PER_READ);
    const names = batch.map(({ name }) => name);
    const ready: ReadonlyMap<string, Omit<ReadyEntry, 'home'>> = marketplace.private
      ? await ports.store.privateReady(privateKeyOf(marketplace), names, listCommit)
      : await ports.catalog.ready(publicKeyOf(marketplace), names, listCommit);
    for (const { name, key, digest } of batch) {
      const found = ready.get(name);
      if (found?.digest !== digest || folderKey(found) !== key) continue;
      const { summary } = found;
      insides.set(name, { counts: countsOf(summary), serverHosts: serverHostsOf(summary) });
    }
  }
  return insides;
}

type Refusal =
  | { kind: 'invalid-plugin'; problems: PluginProblem[] }
  | { kind: 'not-synced' }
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

const TOO_MANY_MARKETPLACES = {
  kind: 'invalid-marketplace' as const,
  problems: [
    {
      path: 'repository',
      message: `A workspace adds at most ${MARKETPLACES_MAX} marketplaces: remove one first.`,
    },
  ],
};

/**
 * What a plugin installed or approved now would hold, as its marketplace's syncs stored it. Only as
 * many bytes of texts are read as there is room for in one review: `room` is what is left of it.
 */
async function plannedOf(
  ports: PluginPorts,
  marketplace: StoredMarketplace,
  names: readonly string[],
  room: { bytes: number },
): Promise<Map<string, Omit<PlannedPlugin, 'neededBy'> | Refusal>> {
  const answers = new Map<string, Omit<PlannedPlugin, 'neededBy'> | Refusal>();
  const wanted: string[] = [];
  for (const name of names) {
    const state = entryStateOf(marketplace, name);
    if (state === undefined) answers.set(name, { kind: 'not-synced' });
    else if (state.state === 'refused') answers.set(name, invalidPlugin(state.problem));
    else wanted.push(name);
  }
  if (wanted.length === 0) return answers;
  // Where each led and what was read of it come together, of one sync and of this very reading of
  // the list. A sync since `marketplace` was read answers none that could be of two.
  const { commit: listCommit } = marketplace.listing;
  const ready: ReadonlyMap<string, ReadyEntry> = marketplace.private
    ? await ports.store.privateReady(privateKeyOf(marketplace), wanted, listCommit)
    : publicReady(await ports.catalog.ready(publicKeyOf(marketplace), wanted, listCommit));
  for (const name of wanted) {
    const entry = entryOf(marketplace.listing.marketplace, name);
    const found = ready.get(name);
    if (!entry || !found) {
      answers.set(name, { kind: 'not-synced' });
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
        ? await ports.store.privateFiles(privateKeyOf(marketplace), key)
        : await ports.catalog.files(key);
    if (files === null) {
      answers.set(name, { kind: 'not-synced' });
      continue;
    }
    const marketplaceRepository = marketplace.repository;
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
  marketplace: StoredMarketplace,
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
  if (marketplace.isLost) return invalidPlugin(ACCESS_LOST);
  if (approval) {
    if (approval.marketplaceCommit !== marketplace.listing.commit) return { kind: 'moved' };
    const commits = Object.values(approval.plugins).map((each) => each.commit);
    if (approvedFor(first) === undefined || !commits.every(isSha)) return { kind: 'moved' };
  }
  const room = { bytes: REVIEW_BYTES_MAX };
  const main = (await plannedOf(ports, marketplace, [first], room)).get(first);
  if (!main || 'kind' in main) return main ?? { kind: 'not-synced' };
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
        const state = dependencyState(dependency, marketplace, all);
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
    const answers = await plannedOf(ports, marketplace, [...asked.keys()], room);
    level = [];
    for (const [name, by] of asked) {
      const answer = answers.get(name) ?? { kind: 'not-synced' as const };
      if ('kind' in answer) {
        const message =
          answer.kind === 'invalid-plugin'
            ? (answer.problems[0]?.message ?? 'It could not be read.')
            : NOT_SYNCED_YET;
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
  marketplace: StoredMarketplace,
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
    dependencies: dependenciesOf(plugin, marketplace, all),
    counts: countsOf(plugin),
    carried: forRunShown(planned.given),
    problems: plugin.problems,
  };
}

function previewOf(
  caller: Caller,
  marketplace: StoredMarketplace,
  all: Everything,
  name: string,
  plan: Extract<Plan, { kind: 'planned' }>,
) {
  const plugins = plan.plugins.map((each) => previewedPlugin(each, marketplace, all));
  return {
    marketplaceId: marketplace.marketplaceId,
    marketplace: marketplace.listing.marketplace.name,
    marketplaceRepository: marketplace.repository,
    marketplaceCommit: marketplace.listing.commit,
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
  marketplace: StoredMarketplace,
  planned: PlannedPlugin,
  installId = ports.ids.newId(),
): ApprovedInstall => ({
  workspaceId: caller.workspaceId,
  installId,
  marketplaceId: marketplace.marketplaceId,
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
  const { marketplaces: kept, installs } = await ports.store.everything(workspaceId);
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
  const marketplaces = kept.map((each): StoredMarketplace => {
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
  return { marketplaces, installs };
}

/** An install of the workspace and the marketplace it came from, which stays while it is installed. */
function installAndMarketplace(
  all: Everything,
  installId: string,
): { install: PluginInstall; marketplace: StoredMarketplace } | null {
  const install = all.installs.find((each) => each.installId === installId);
  const marketplace = all.marketplaces.find(
    (each) => each.marketplaceId === install?.marketplaceId,
  );
  return install && marketplace ? { install, marketplace } : null;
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

  const marketplaceNow = async (caller: Caller, marketplaceId: string) => {
    const all = await everythingOf(ports, caller.workspaceId);
    const marketplace = all.marketplaces.find((each) => each.marketplaceId === marketplaceId);
    return { all, marketplace };
  };

  /** A private repository an owner or admin named, read with the workspace's token, and added. */
  async function addPrivate(caller: Caller, repository: string, ref: string | null) {
    const opening = await openPrivateByName(ports, caller.workspaceId, repository);
    if (opening.kind === 'not-found') return { kind: 'repository-not-found' } as const;
    if (opening.kind !== 'opened') return { kind: 'repository-unavailable' } as const;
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
      return { kind: 'invalid-marketplace', problems: answer.problems } as const;
    }
    if (answer.kind === 'not-found') return { kind: 'repository-not-found' } as const;
    if (answer.kind !== 'read') return { kind: 'repository-unavailable' } as const;
    const list = { ...answer.list, installationId: opening.installationId };
    const key = { workspaceId: caller.workspaceId, marketplaceId: ports.ids.newId() };
    const inserted = await store.insertMarketplace(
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
      MARKETPLACES_MAX,
    );
    if (inserted === 'exists') return { kind: 'exists' } as const;
    if (inserted === 'full') return TOO_MANY_MARKETPLACES;
    await waitedFor(ports.syncs.syncAdded(key, list));
    return { kind: 'added', marketplaceId: key.marketplaceId } as const;
  }

  /** A repository anyone can read: the catalog's, for every workspace, and added. */
  async function addPublic(caller: Caller, repository: string, ref: string | null) {
    const opened = await catalog.open(repository, ref, caller.workspaceId);
    switch (opened.kind) {
      case 'opened':
        break;
      case 'not-found':
        return { kind: 'repository-not-found' } as const;
      case 'invalid':
        return { kind: 'invalid-marketplace', problems: opened.problems } as const;
      case 'unavailable':
      case 'rate-limited':
        return { kind: 'repository-unavailable' } as const;
    }
    const marketplaceId = ports.ids.newId();
    const inserted = await store.insertMarketplace(
      {
        workspaceId: caller.workspaceId,
        marketplaceId,
        repository: opened.repository,
        repositoryId: opened.repositoryId,
        ref,
        private: false,
        addedBy: caller.personId,
        addedAt: nowOf(ports),
      },
      null,
      MARKETPLACES_MAX,
    );
    if (inserted === 'exists') return { kind: 'exists' } as const;
    if (inserted === 'full') return TOO_MANY_MARKETPLACES;
    await waitedFor(opened.synced);
    return { kind: 'added', marketplaceId } as const;
  }

  return {
    async list(caller) {
      const [all, plugins, held] = await Promise.all([
        everythingOf(ports, caller.workspaceId),
        store.installedPlugins(caller.workspaceId),
        ports.installations.ofWorkspace(caller.workspaceId),
      ]);
      const byId = new Map(all.marketplaces.map((each) => [each.marketplaceId, each]));
      const gitHub = held.length > 0 ? 'connected' : 'not_connected';
      return {
        canManage: mayManageConnections(caller.role),
        gitHub: ports.github === null ? 'not_configured' : gitHub,
        marketplaces: all.marketplaces.map((each) => marketplaceView(each, now())),
        suggested: SUGGESTED_MARKETPLACES.filter(
          ({ repository }) =>
            !all.marketplaces.some((each) => sameRepository(each.repository, repository)),
        ).map((each) => ({ ...each })),
        plugins: all.installs.map((each) => summaryOf(each, byId.get(each.marketplaceId))),
        components: componentsOf(all, plugins),
      };
    },

    async available(caller) {
      const all = await everythingOf(ports, caller.workspaceId);
      const plugins: AvailablePlugin[] = [];
      for (const marketplace of all.marketplaces) {
        const { marketplaceId } = marketplace;
        // Every member sees what a marketplace lists; inside a private one, only who may preview it.
        const insides = mayReadMarketplace(caller.role, marketplace)
          ? await insidesOf(ports, marketplace)
          : new Map<string, Inside>();
        for (const { homepage: _homepage, ...entry } of entriesOf(marketplace, all.installs)) {
          const inside = insides.get(entry.name) ?? { counts: null, serverHosts: [] };
          plugins.push({ marketplaceId, ...entry, ...inside });
        }
      }
      return { plugins };
    },

    async addMarketplace(caller, asked) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const repository = readRepository(asked.repository);
      if (repository === null) {
        const message = 'Enter a GitHub repository, like `sprocket/claude-code-marketplace`.';
        return { kind: 'invalid-marketplace', problems: [{ path: 'repository', message }] };
      }
      const ref = readRef(asked.ref);
      if (!ref.ok) {
        return { kind: 'invalid-marketplace', problems: [{ path: 'ref', message: ref.message }] };
      }
      const { marketplaces } = await everythingOf(ports, caller.workspaceId);
      const held = marketplaces.find((each) => sameRepository(each.repository, repository));
      // One whose syncs do not finish may have lost its name to another repository: their ids say.
      const isSettled = held?.listing.sync.state === 'ok' || held?.listing.sync.state === 'syncing';
      if (isSettled) return { kind: 'exists' };
      // Before anything is read; counted again as it is written.
      if (marketplaces.length >= MARKETPLACES_MAX) return TOO_MANY_MARKETPLACES;

      // One the workspace covers as private is read with its token. Any other as anyone could.
      const isCovered = await coversPrivate(ports, caller.workspaceId, repository);
      let added = isCovered
        ? await addPrivate(caller, repository, ref.ref)
        : await addPublic(caller, repository, ref.ref);
      if (!isCovered && added.kind === 'repository-not-found') {
        added = await addPrivate(caller, repository, ref.ref);
      }
      if (added.kind !== 'added') return added;
      const { marketplace } = await marketplaceNow(caller, added.marketplaceId);
      if (!marketplace) return { kind: 'repository-unavailable' };
      return { kind: 'added', marketplace: marketplaceView(marketplace, now()) };
    },

    async marketplace(caller, marketplaceId) {
      const { all, marketplace } = await marketplaceNow(caller, marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      const canManage = mayManageConnections(caller.role);
      return {
        kind: 'found',
        marketplace: marketplaceDetail(marketplace, all.installs, canManage, now()),
      };
    },

    async refreshMarketplace(caller, marketplaceId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const before = await marketplaceNow(caller, marketplaceId);
      if (!before.marketplace) return { kind: 'marketplace-not-found' };
      const { workspaceId } = caller;
      const { repository } = before.marketplace;
      const syncing: Promise<SyncAnswer> = before.marketplace.private
        ? ports.syncs.refresh(privateKeyOf(before.marketplace))
        : catalog.refresh({ ...publicKeyOf(before.marketplace), repository }, workspaceId);
      const answer = await waitedFor(syncing);
      if (answer?.kind === 'invalid') {
        return { kind: 'invalid-marketplace', problems: answer.problems };
      }
      if (answer?.kind === 'failed') {
        return answer.failure.kind === 'not-found'
          ? { kind: 'repository-not-found' }
          : { kind: 'repository-unavailable' };
      }
      const { all, marketplace } = await marketplaceNow(caller, marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      return {
        kind: 'refreshed',
        marketplace: marketplaceDetail(marketplace, all.installs, true, now()),
      };
    },

    async removeMarketplace(caller, marketplaceId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      switch (await store.removeMarketplace(caller.workspaceId, marketplaceId)) {
        case 'removed':
          return { kind: 'removed' };
        case 'not_found':
          return { kind: 'marketplace-not-found' };
        case 'in_use': {
          const installs = await store.installs(caller.workspaceId);
          return {
            kind: 'in-use',
            plugins: named(installs.filter((each) => each.marketplaceId === marketplaceId)),
          };
        }
      }
    },

    async preview(caller, marketplaceId, name) {
      const { all, marketplace } = await marketplaceNow(caller, marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      if (!mayReadMarketplace(caller.role, marketplace)) return { kind: 'not-allowed' };
      if (!entryOf(marketplace.listing.marketplace, name)) return { kind: 'plugin-not-found' };
      const plan = await planOf(ports, marketplace, all, name);
      if (plan.kind === 'moved') return { kind: 'not-synced' };
      if (plan.kind !== 'planned') return plan;
      const install = all.installs.find(
        (each) => each.marketplaceId === marketplaceId && each.name === name,
      );
      return {
        kind: 'read',
        preview: {
          ...previewOf(caller, marketplace, all, name, plan),
          installId: install?.installId ?? null,
          installedCommit: install?.commit ?? null,
        },
      };
    },

    async install(caller, marketplaceId, name, approval) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const { all, marketplace } = await marketplaceNow(caller, marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      if (!entryOf(marketplace.listing.marketplace, name)) return { kind: 'plugin-not-found' };
      const installed = all.installs.some(
        (each) => each.marketplaceId === marketplaceId && each.name === name,
      );
      if (installed) return { kind: 'already-installed' };
      const plan = await planOf(ports, marketplace, all, name, approval);
      if (plan.kind !== 'planned') return plan;
      const installs = plan.plugins.map((each) => installOf(ports, caller, marketplace, each));
      const privateList = privateListOf(marketplace);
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
            installed: installs.map((each) => summaryOf(each, marketplace)),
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
      const found = installAndMarketplace(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { marketplace } = found;
      const install = await store.approved(caller.workspaceId, installId);
      if (!install) return { kind: 'plugin-not-found' };
      const files = await filesOfInstall(ports, install);
      const canManage = mayManageConnections(caller.role);
      return { kind: 'found', plugin: detailOf(install, files, marketplace, all, canManage) };
    },

    async previewUpdate(caller, installId) {
      const all = await everythingOf(ports, caller.workspaceId);
      const found = installAndMarketplace(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { install, marketplace } = found;
      if (!mayReadMarketplace(caller.role, marketplace)) return { kind: 'not-allowed' };
      if (!entryOf(marketplace.listing.marketplace, install.name)) return { kind: 'unlisted' };
      const plan = await planOf(ports, marketplace, all, install.name);
      if (plan.kind === 'moved') return { kind: 'not-synced' };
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
          ...previewOf(caller, marketplace, all, install.name, plan),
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
      const found = installAndMarketplace(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { install, marketplace } = found;
      if (!entryOf(marketplace.listing.marketplace, install.name)) return { kind: 'unlisted' };
      const plan = await planOf(ports, marketplace, all, install.name, approval);
      if (plan.kind !== 'planned') return plan;
      const [next, ...newlyNeeded] = plan.plugins;
      if (!next) throw new Error('A plan of no plugin.');
      const updated = installOf(ports, caller, marketplace, next, installId);
      const added = newlyNeeded.map((each) => installOf(ports, caller, marketplace, each));
      const written = await store.replaceInstall(updated, added, {
        fromCommit: install.commit,
        privateList: privateListOf(marketplace),
        relies: plan.relies,
        most: INSTALLED_MAX,
      });
      if (written === 'changed') return { kind: 'moved' };
      if (written === 'full') return TOO_MANY_PLUGINS;
      return {
        kind: 'updated',
        updated: [summaryOf(updated, marketplace)],
        added: added.map((each) => summaryOf(each, marketplace)),
        missing: plan.missing,
      };
    },

    async remove(caller, installId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const all = await everythingOf(ports, caller.workspaceId);
      const install = all.installs.find((each) => each.installId === installId);
      if (!install) return { kind: 'plugin-not-found' };
      const needing = (installs: readonly PluginInstall[]) =>
        neededBy(install, { marketplaces: all.marketplaces, installs });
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
