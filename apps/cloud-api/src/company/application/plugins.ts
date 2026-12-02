import type {
  MarketplaceEntry,
  Plugin,
  PluginFiles,
  PluginMcpServer,
  PluginProblem,
} from '@consola/factory-spec';
import type { Caller } from '../domain/caller.js';
import { mayManageConnections } from '../domain/connections.js';
import {
  changesBetween,
  connectable,
  dependencyState,
  DEPENDENCIES_INSTALLED_MAX,
  entryOf,
  isSha,
  mayReadMarketplace,
  neededBy,
  NOT_SYNCED_YET,
  readRef,
  readRepository,
  sameRepository,
  shownSync,
  SUGGESTED_MARKETPLACES,
  textAt,
  titleOf,
  updateOf,
  webAddress,
} from '../domain/plugins.js';
import type {
  ContentHome,
  EntryState,
  Listing,
  PluginInstall,
  StoredMarketplace,
} from '../domain/plugins.js';
import type {
  InstalledPlugin,
  KeptMarketplace,
  PluginStore,
  PrivateKey,
  PublicListing,
  PublicPluginCatalog,
} from './pluginPorts.js';
import { openPrivateByName } from './pluginRepositories.js';
import { readOwnList } from './pluginSync.js';
import type { PluginSyncs, SyncPorts } from './pluginSync.js';
import type {
  DependencyView,
  MarketplaceDetail,
  MarketplaceView,
  MissingPlugin,
  NamedInstall,
  PluginApproval,
  PluginComponents,
  PluginCounts,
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
export type PluginPorts = SyncPorts & {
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

const privateKeyOf = (marketplace: StoredMarketplace): PrivateKey => ({
  workspaceId: marketplace.workspaceId,
  marketplaceId: marketplace.marketplaceId,
});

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
    sync: {
      state: 'syncing',
      problem: null,
      syncedAt: null,
      syncedCommit: null,
      nextSyncAt: null,
      startedAt: null,
    },
  };
}

// What is stored, as a page shows it.

const countsOf = (plugin: Plugin): PluginCounts => ({
  skills: plugin.skills.length,
  mcpServers: plugin.mcpServers.length,
  agents: plugin.agents.length,
  commands: plugin.commands.length,
  hooks: plugin.hooks.length,
});

const mcpFacts = (server: PluginMcpServer) => ({ ...server, connectable: connectable(server) });

function summaryOf(
  install: PluginInstall,
  marketplace: StoredMarketplace | undefined,
): PluginSummary {
  const { plugin } = install;
  return {
    installId: install.installId,
    name: install.name,
    title: titleOf({ name: install.name, displayName: plugin.displayName }),
    description: plugin.description,
    ...(plugin.version === undefined ? {} : { version: plugin.version }),
    marketplaceId: install.marketplaceId,
    repository: install.repository,
    commit: install.commit,
    installedAt: install.installedAt,
    installedBy: install.installedBy,
    updateAvailable: updateOf(install, marketplace),
    counts: countsOf(plugin),
    problems: plugin.problems.length,
  };
}

function marketplaceView(marketplace: StoredMarketplace, now: number): MarketplaceView {
  const { listing } = marketplace;
  const sync = shownSync(listing.sync, now);
  return {
    marketplaceId: marketplace.marketplaceId,
    repository: marketplace.repository,
    ...(marketplace.ref === null ? {} : { ref: marketplace.ref }),
    title: listing.marketplace.name,
    description: listing.marketplace.description,
    visibility: marketplace.private ? 'private' : 'public',
    commit: listing.commit,
    readAt: listing.readAt,
    pluginCount: listing.marketplace.plugins.length,
    problems: listing.problems,
    syncState: sync.state,
    syncedAt: sync.syncedAt,
    syncedCommit: sync.syncedCommit,
    syncProblem: sync.problem,
    nextSyncAt: sync.state === 'syncing' ? null : sync.nextSyncAt,
  };
}

function marketplaceDetail(
  marketplace: StoredMarketplace,
  installs: readonly PluginInstall[],
  canManage: boolean,
  now: number,
): MarketplaceDetail {
  const { owner, plugins } = marketplace.listing.marketplace;
  const installed = new Map(
    installs
      .filter((each) => each.marketplaceId === marketplace.marketplaceId)
      .map((each) => [each.name, each.installId]),
  );
  return {
    ...marketplaceView(marketplace, now),
    canManage,
    ...(owner === undefined ? {} : { owner }),
    entries: plugins.map(({ manifest: _manifest, displayName, homepage, ...entry }) => {
      const address = webAddress(homepage);
      const state = Object.hasOwn(marketplace.listing.entries, entry.name)
        ? marketplace.listing.entries[entry.name]
        : undefined;
      return {
        ...entry,
        title: titleOf({ name: entry.name, displayName }),
        ...(address === undefined ? {} : { homepage: address }),
        installId: installed.get(entry.name) ?? null,
        state: state?.state ?? 'pending',
        commit: state?.commit ?? null,
        problem: state?.state === 'refused' ? state.problem : null,
      };
    }),
  };
}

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
  installs.map(({ installId, name, plugin }) => ({
    installId,
    title: titleOf({ name, displayName: plugin.displayName }),
  }));

function detailOf(
  install: PluginInstall,
  files: PluginFiles,
  marketplace: StoredMarketplace,
  all: Everything,
  canManage: boolean,
): PluginDetail {
  const { plugin } = install;
  return {
    ...summaryOf(install, marketplace),
    ...aboutOf(plugin),
    ...partsOf(plugin, files),
    canManage,
    marketplace: marketplace.listing.marketplace.name,
    path: install.path,
    dependencies: dependenciesOf(plugin, marketplace, all),
    neededBy: named(neededBy(install, all)),
    problemList: plugin.problems,
  };
}

function componentsOf(all: Everything): PluginComponents {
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
  for (const { installId, marketplaceId, name, plugin } of all.installs) {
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
  home: ContentHome;
  repository: string;
  commit: string;
  path: string;
  digest: string;
  plugin: Plugin;
  files: PluginFiles;
};

type Refusal =
  | { kind: 'invalid-plugin'; problems: PluginProblem[] }
  | { kind: 'not-synced' }
  | { kind: 'moved' };

type Plan = { kind: 'planned'; plugins: PlannedPlugin[]; missing: MissingPlugin[] } | Refusal;

const invalidPlugin = (message: string, path = ''): Refusal => ({
  kind: 'invalid-plugin',
  problems: [{ path, message }],
});

/** What a plugin installed or approved now would hold, as the marketplace's last sync stored it. */
async function plannedOf(
  ports: PluginPorts,
  marketplace: StoredMarketplace,
  names: readonly string[],
): Promise<Map<string, Omit<PlannedPlugin, 'neededBy'> | Refusal>> {
  const answers = new Map<string, Omit<PlannedPlugin, 'neededBy'> | Refusal>();
  const ready: string[] = [];
  for (const name of names) {
    const state = Object.hasOwn(marketplace.listing.entries, name)
      ? marketplace.listing.entries[name]
      : undefined;
    if (state === undefined) answers.set(name, { kind: 'not-synced' });
    else if (state.state === 'refused') answers.set(name, invalidPlugin(state.problem));
    else ready.push(name);
  }
  if (ready.length === 0) return answers;
  const summaries = marketplace.private
    ? await ports.store.privateSummaries(privateKeyOf(marketplace), ready)
    : await ports.catalog.summaries(publicKeyOf(marketplace), ready);
  for (const name of ready) {
    const state = marketplace.listing.entries[name];
    const entry = entryOf(marketplace.listing.marketplace, name);
    const plugin = summaries.get(name);
    if (state?.state !== 'ready' || !entry || !plugin) {
      answers.set(name, { kind: 'not-synced' });
      continue;
    }
    const key = { repository: state.repository, commit: state.commit, path: state.path };
    const files =
      state.home === 'private'
        ? await ports.store.privateFiles(marketplace.workspaceId, key)
        : await ports.catalog.files(key);
    if (files === null) {
      answers.set(name, { kind: 'not-synced' });
      continue;
    }
    answers.set(name, { name, entry, home: state.home, ...key, digest: state.digest, plugin, files });
  }
  return answers;
}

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
  const approvedFor = (name: string): string | undefined =>
    approval && Object.hasOwn(approval.commits, name) ? approval.commits[name] : undefined;
  if (approval) {
    if (approval.marketplaceCommit !== marketplace.listing.commit) return { kind: 'moved' };
    const commits = Object.values(approval.commits);
    if (approvedFor(first) === undefined || !commits.every(isSha)) return { kind: 'moved' };
  }
  const main = (await plannedOf(ports, marketplace, [first])).get(first);
  if (!main || 'kind' in main) return main ?? { kind: 'not-synced' };
  if (approval && approvedFor(first) !== main.commit) return { kind: 'moved' };

  const plugins: PlannedPlugin[] = [{ ...main, neededBy: null }];
  const missing: MissingPlugin[] = [];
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
        if (state.status === 'installed' || taken.has(name)) continue;
        taken.add(name);
        // The first is in `taken` too.
        if (taken.size > DEPENDENCIES_INSTALLED_MAX + 1) {
          const message = `One install brings at most ${DEPENDENCIES_INSTALLED_MAX} plugins with it.`;
          missing.push({ name, neededBy: by, message });
        } else asked.set(name, by);
      }
    }
    const answers = await plannedOf(ports, marketplace, [...asked.keys()]);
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
    const approved = Object.keys(approval.commits);
    const exact =
      approved.length === plugins.length &&
      plugins.every((each) => approvedFor(each.name) === each.commit);
    if (!exact) return { kind: 'moved' };
  }
  return { kind: 'planned', plugins, missing };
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
    dependencies: dependenciesOf(plugin, marketplace, all),
    counts: countsOf(plugin),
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
): PluginInstall => ({
  workspaceId: caller.workspaceId,
  installId,
  marketplaceId: marketplace.marketplaceId,
  name: planned.name,
  home: planned.home,
  repository: planned.repository,
  commit: planned.commit,
  path: planned.path,
  digest: planned.digest,
  entry: planned.entry,
  plugin: planned.plugin,
  installedBy: caller.personId,
  installedAt: nowOf(ports),
});

/** Every workspace's marketplace with its listing, wherever it is stored, and its installs. */
async function everythingOf(
  ports: Pick<PluginPorts, 'store'> & { catalog: Pick<PublicPluginCatalog, 'listings'> },
  workspaceId: string,
): Promise<Everything> {
  const [kept, installs] = await Promise.all([
    ports.store.marketplaces(workspaceId),
    ports.store.installs(workspaceId),
  ]);
  const publicKeys = kept.filter((each) => !each.private).map(publicKeyOf);
  const listings = await ports.catalog.listings(publicKeys);
  const marketplaces = kept.map((each): StoredMarketplace => {
    if (each.private) return { ...each, listing: each.listing ?? noListing(each) };
    const found = listings.find(
      (listing) => listing.repositoryId === each.repositoryId && listing.ref === each.ref,
    );
    return { ...each, listing: found ? listingOfPublic(found) : noListing(each) };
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

/** An install's stored files, wherever they live. */
const filesOfInstall = async (
  ports: Pick<PluginPorts, 'store'> & { catalog: Pick<PublicPluginCatalog, 'files'> },
  install: PluginInstall,
): Promise<PluginFiles> => {
  const key = { repository: install.repository, commit: install.commit, path: install.path };
  const files =
    install.home === 'private'
      ? await ports.store.privateFiles(install.workspaceId, key)
      : await ports.catalog.files(key);
  return files ?? { texts: [], binaries: [] };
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
  async function addPrivate(
    caller: Caller,
    repository: string,
    ref: string | null,
  ) {
    const opening = await openPrivateByName(ports, caller.workspaceId, repository);
    if (opening.kind === 'not-found') return { kind: 'repository-not-found' } as const;
    if (opening.kind !== 'opened') return { kind: 'repository-unavailable' } as const;
    let answer: Awaited<ReturnType<typeof readOwnList>>;
    try {
      answer = await readOwnList(opening.own, ref, nowOf(ports));
    } finally {
      await opening.close();
    }
    if (answer.kind === 'invalid') {
      return { kind: 'invalid-marketplace', problems: answer.problems } as const;
    }
    if (answer.kind === 'not-found') return { kind: 'repository-not-found' } as const;
    if (answer.kind !== 'read') return { kind: 'repository-unavailable' } as const;
    const { list } = answer;
    const marketplaceId = ports.ids.newId();
    const inserted = await store.insertMarketplace(
      {
        workspaceId: caller.workspaceId,
        marketplaceId,
        repository: list.repository,
        repositoryId: list.repositoryId,
        ref,
        private: true,
        addedBy: caller.personId,
        addedAt: nowOf(ports),
      },
      {
        commit: list.commit,
        readAt: list.readAt,
        marketplace: list.marketplace,
        problems: list.problems,
        sync: {
          state: 'syncing',
          problem: null,
          syncedAt: null,
          syncedCommit: null,
          nextSyncAt: null,
          startedAt: null,
        },
      },
    );
    if (inserted === 'exists') return { kind: 'exists' } as const;
    await waitedFor(ports.syncs.sync({ workspaceId: caller.workspaceId, marketplaceId }, list));
    return { kind: 'added', marketplaceId } as const;
  }

  return {
    async list(caller) {
      const [all, held] = await Promise.all([
        everythingOf(ports, caller.workspaceId),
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
        components: componentsOf(all),
      };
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
      const held = await store.marketplaces(caller.workspaceId);
      if (held.some((each) => sameRepository(each.repository, repository))) {
        return { kind: 'exists' };
      }

      // Read as anyone could first: a public one is the catalog's, for every workspace.
      const opened = await catalog.open(repository, ref.ref);
      let marketplaceId: string;
      switch (opened.kind) {
        case 'opened': {
          marketplaceId = ports.ids.newId();
          const inserted = await store.insertMarketplace(
            {
              workspaceId: caller.workspaceId,
              marketplaceId,
              repository: opened.repository,
              repositoryId: opened.repositoryId,
              ref: ref.ref,
              private: false,
              addedBy: caller.personId,
              addedAt: nowOf(ports),
            },
            null,
          );
          if (inserted === 'exists') return { kind: 'exists' };
          await waitedFor(opened.synced);
          break;
        }
        case 'not-found': {
          const added = await addPrivate(caller, repository, ref.ref);
          if (added.kind !== 'added') return added;
          ({ marketplaceId } = added);
          break;
        }
        case 'invalid':
          return { kind: 'invalid-marketplace', problems: opened.problems };
        case 'unavailable':
        case 'rate-limited':
          return { kind: 'repository-unavailable' };
      }
      const { marketplace } = await marketplaceNow(caller, marketplaceId);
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
      const answer = await waitedFor(
        before.marketplace.private
          ? ports.syncs.sync(privateKeyOf(before.marketplace))
          : catalog.refresh(publicKeyOf(before.marketplace)),
      );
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
      const listing = marketplace.private
        ? { key: privateKeyOf(marketplace), commit: marketplace.listing.commit }
        : null;
      switch (await store.insertInstalls(installs, listing)) {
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
      }
    },

    async plugin(caller, installId) {
      const all = await everythingOf(ports, caller.workspaceId);
      const found = installAndMarketplace(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { install, marketplace } = found;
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
      const before = { plugin: install.plugin, files: await filesOfInstall(ports, install) };
      return {
        kind: 'read',
        preview: {
          ...previewOf(caller, marketplace, all, install.name, plan),
          installId,
          from: install.commit,
          to: next.commit,
          changes: changesBetween(before, next),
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
        privateListing: marketplace.private
          ? { key: privateKeyOf(marketplace), commit: marketplace.listing.commit }
          : null,
      });
      if (written === 'changed') return { kind: 'moved' };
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
      const needing = neededBy(install, all);
      if (needing.length > 0) return { kind: 'needed', plugins: named(needing) };
      const removed = await store.removeInstall(caller.workspaceId, installId);
      return removed === 'removed' ? { kind: 'removed' } : { kind: 'plugin-not-found' };
    },
  };
}

/**
 * Every plugin installed for a workspace, with its stored files, wherever they live, and the
 * marketplace's entry it was approved with, in their names' order. Nothing is asked of GitHub.
 */
export async function installedPluginFiles(
  ports: Pick<PluginPorts, 'store'> & { catalog: Pick<PublicPluginCatalog, 'listings' | 'files'> },
  workspaceId: string,
): Promise<InstalledPlugin[]> {
  const all = await everythingOf(ports, workspaceId);
  if (all.installs.length === 0) return [];
  const names = new Map(
    all.marketplaces.map((each) => [each.marketplaceId, each.listing.marketplace.name]),
  );
  return Promise.all(
    all.installs.map(async (install) => ({
      installId: install.installId,
      name: install.name,
      marketplace: names.get(install.marketplaceId) ?? '',
      repository: install.repository,
      commit: install.commit,
      path: install.path,
      plugin: install.plugin,
      entry: install.entry,
      files: await filesOfInstall(ports, install),
    })),
  );
}
