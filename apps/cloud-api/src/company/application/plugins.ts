import {
  MARKETPLACE_PATH,
  marketplaceOfOne,
  PLUGIN_MANIFEST_PATH,
  readMarketplace,
  readPlugin,
} from '@consola/factory-spec';
import type {
  MarketplaceEntry,
  MarketplaceRead,
  Plugin,
  PluginFiles,
  PluginMcpServer,
  PluginProblem,
} from '@consola/factory-spec';
import type { Caller } from '../domain/caller.js';
import { mayManageConnections } from '../domain/connections.js';
import {
  connectable,
  dependencyState,
  DEPENDENCIES_INSTALLED_MAX,
  entryOf,
  neededBy,
  placeOf,
  readRef,
  readRepository,
  sameRepository,
  SUGGESTED_MARKETPLACES,
  textAt,
  titleOf,
  updateOf,
  webAddress,
} from '../domain/plugins.js';
import type {
  LatestOfPlugin,
  MarketplaceReadNow,
  PluginInstall,
  StoredMarketplace,
} from '../domain/plugins.js';
import type {
  FolderRead,
  InstallWithFiles,
  PluginStore,
  RepositoryReader,
  WantedFolder,
} from './pluginPorts.js';
import { readingRepository } from './pluginRepositories.js';
import type { RepositoryAccessPorts } from './pluginRepositories.js';
import type {
  DependencyView,
  MarketplaceDetail,
  MarketplaceView,
  MissingPlugin,
  NamedInstall,
  PluginComponents,
  PluginCounts,
  PluginDetail,
  PluginParts,
  Plugins,
  PluginSummary,
} from './pluginViews.js';
import type { Ids } from './ports.js';

/*
 * A workspace's agent plugins (CON-268): the GitHub repositories it reads plugins from, and the
 * plugins installed from them. Every member reads; only owners and admins change anything
 * (`mayManageConnections`). A use case answers in the order it checks: the caller's role (a member
 * is refused before anything is read), the marketplace or the install, what was sent, what GitHub
 * answers, then what the store finds.
 *
 * GitHub is asked only when a person adds or refreshes a marketplace, or previews, installs or
 * updates a plugin; a page's load never asks it. What is installed is the files kept at one commit,
 * the one the person saw, and stays so until they update it. Every text is untrusted, and none is
 * logged.
 */

/** What the plugins' use cases need. */
export type PluginPorts = RepositoryAccessPorts & {
  store: PluginStore;
  reader: RepositoryReader;
  ids: Ids;
};

type Refusal =
  | { kind: 'repository-not-found' }
  | { kind: 'repository-unavailable' }
  | { kind: 'invalid-plugin'; problems: PluginProblem[] }
  | { kind: 'moved' };

/** A plugin's files as its repository holds them at one commit, read into a plugin. */
type ReadEntry = {
  repository: string;
  commit: string;
  path: string;
  private: boolean;
  files: PluginFiles;
  digest: string;
  plugin: Plugin;
};

type Everything = { marketplaces: StoredMarketplace[]; installs: PluginInstall[] };

/** The folder of a marketplace's repository that holds its file, and a plugin's manifest. */
const MANIFESTS = '.claude-plugin';

const nowOf = (ports: PluginPorts): string =>
  new Date(ports.clock.nowSeconds() * 1000).toISOString();

const refused = (kind: 'not-found' | 'unavailable') =>
  kind === 'not-found'
    ? ({ kind: 'repository-not-found' } as const)
    : ({ kind: 'repository-unavailable' } as const);

const invalidPlugin = (message: string, path = ''): Refusal => ({
  kind: 'invalid-plugin',
  problems: [{ path, message }],
});

// What the store holds, as a page shows it.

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

function marketplaceView(marketplace: StoredMarketplace): MarketplaceView {
  return {
    marketplaceId: marketplace.marketplaceId,
    repository: marketplace.repository,
    ...(marketplace.ref === null ? {} : { ref: marketplace.ref }),
    title: marketplace.marketplace.name,
    description: marketplace.marketplace.description,
    visibility: marketplace.private ? 'private' : 'public',
    commit: marketplace.commit,
    readAt: marketplace.readAt,
    pluginCount: marketplace.marketplace.plugins.length,
    problems: marketplace.problems,
  };
}

function marketplaceDetail(
  marketplace: StoredMarketplace,
  installs: readonly PluginInstall[],
  canManage: boolean,
): MarketplaceDetail {
  const { owner, plugins } = marketplace.marketplace;
  const installed = new Map(
    installs
      .filter((each) => each.marketplaceId === marketplace.marketplaceId)
      .map((each) => [each.name, each.installId]),
  );
  return {
    ...marketplaceView(marketplace),
    canManage,
    ...(owner === undefined ? {} : { owner }),
    entries: plugins.map(({ manifest: _manifest, displayName, homepage, ...entry }) => {
      const address = webAddress(homepage);
      return {
        ...entry,
        title: titleOf({ name: entry.name, displayName }),
        ...(address === undefined ? {} : { homepage: address }),
        installId: installed.get(entry.name) ?? null,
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
    marketplace: marketplace.marketplace.name,
    path: install.path,
    dependencies: dependenciesOf(plugin, marketplace, all),
    neededBy: named(neededBy(install, all)),
    problemList: plugin.problems,
  };
}

function componentsOf(all: Everything): PluginComponents {
  const titles = new Map(
    all.marketplaces.map((each) => [each.marketplaceId, each.marketplace.name]),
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

// What GitHub holds, read.

/** A marketplace from its repository's `.claude-plugin` folder. */
function marketplaceFrom(folder: FolderRead): MarketplaceRead {
  if (!folder.ok) {
    return { ok: false, problems: [{ path: MANIFESTS, message: folder.message }] };
  }
  const { texts, binaries } = folder.files;
  for (const path of [MARKETPLACE_PATH, PLUGIN_MANIFEST_PATH]) {
    const name = path.slice(MANIFESTS.length + 1);
    const file = texts.find((each) => each.path === name);
    if (file) {
      return path === MARKETPLACE_PATH
        ? readMarketplace(file.content)
        : marketplaceOfOne(file.content);
    }
    if (binaries.includes(name)) {
      return { ok: false, problems: [{ path, message: 'It is not text.' }] };
    }
  }
  const message =
    'The repository has no `marketplace.json`, and is no plugin of its own (`plugin.json`).';
  return { ok: false, problems: [{ path: MARKETPLACE_PATH, message }] };
}

type MarketplaceNow =
  | { kind: 'read'; read: MarketplaceReadNow }
  | { kind: 'invalid-marketplace'; problems: PluginProblem[] }
  | { kind: 'repository-not-found' }
  | { kind: 'repository-unavailable' };

/**
 * Reads a marketplace's repository, and what it holds now for each of `installs`, the plugins
 * installed from it: those of its own repository from the same download, the others from theirs.
 */
async function readMarketplaceNow(
  ports: PluginPorts,
  workspaceId: string,
  at: { repository: string; ref: string | null },
  installs: readonly PluginInstall[],
  before: Record<string, LatestOfPlugin>,
): Promise<MarketplaceNow> {
  const readAt = nowOf(ports);
  // A folder is read where the install's is: one that moved reads as changed.
  const paths = [
    ...new Set(
      installs
        .filter((each) => sameRepository(each.repository, at.repository))
        .map((each) => each.path),
    ),
  ];
  const answer = await readingRepository(ports, workspaceId, at.repository, async (token) => {
    const found = await ports.reader.resolve(at.repository, { ref: at.ref ?? undefined, token });
    if (found.kind !== 'resolved') return found;
    const { repository, sha } = found.resolved;
    const wanted: WantedFolder[] = [
      { path: MANIFESTS, keep: 'files' },
      ...paths.map((path): WantedFolder => ({ path, keep: 'digest' })),
    ];
    const read = await ports.reader.readFolders(repository, sha, wanted, token);
    return read.kind === 'read' ? { ...read, resolved: found.resolved } : read;
  });
  switch (answer.kind) {
    case 'not-found':
    case 'unavailable':
      return refused(answer.kind);
    case 'no-such-ref': {
      const message =
        at.ref === null
          ? 'The repository is empty.'
          : 'The repository has no branch, tag or commit of that name.';
      return { kind: 'invalid-marketplace', problems: [{ path: '', message }] };
    }
    case 'too-large':
      return { kind: 'invalid-marketplace', problems: [{ path: '', message: answer.message }] };
    case 'read':
      break;
  }
  const [manifests, ...folders] = answer.folders;
  if (!manifests) throw new Error('A folder that was asked for was not read.');
  const parsed = marketplaceFrom(manifests);
  if (!parsed.ok) return { kind: 'invalid-marketplace', problems: parsed.problems };
  const { marketplace } = parsed;
  const { sha } = answer.resolved;

  const digests = new Map(
    paths.map((path, index) => {
      const folder = folders[index];
      return [path, folder?.ok ? folder.digest : null];
    }),
  );
  const latest: Record<string, LatestOfPlugin> = {};
  const problems = [...parsed.problems];
  for (const install of installs) {
    const entry = entryOf(marketplace, install.name);
    if (!entry || entry.source.kind === 'unsupported') continue;
    if (entry.source.kind === 'path') {
      const digest = entry.source.path === install.path ? (digests.get(install.path) ?? null) : null;
      latest[install.name] = { commit: sha, digest };
      continue;
    }
    const found = await latestElsewhere(ports, workspaceId, install, entry.source);
    if (found) latest[install.name] = found;
    else {
      const kept = before[install.name];
      if (kept) latest[install.name] = kept;
      problems.push({
        path: MARKETPLACE_PATH,
        message: `GitHub did not say whether \`${install.name}\` has an update.`,
      });
    }
  }
  return {
    kind: 'read',
    read: {
      repository: answer.resolved.repository,
      private: answer.resolved.private,
      commit: sha,
      readAt,
      marketplace,
      problems,
      latest,
    },
  };
}

/** What another repository holds now for an installed plugin, or null when GitHub did not say. */
async function latestElsewhere(
  ports: PluginPorts,
  workspaceId: string,
  install: PluginInstall,
  source: Extract<MarketplaceEntry['source'], { kind: 'github' }>,
): Promise<LatestOfPlugin | null> {
  const path = source.path ?? '';
  const answer = await readingRepository(ports, workspaceId, source.repository, async (token) => {
    let { sha } = source;
    if (sha === undefined) {
      const found = await ports.reader.resolve(source.repository, { ref: source.ref, token });
      if (found.kind !== 'resolved') return found;
      ({ sha } = found.resolved);
    }
    // The commit it is at holds the files it has: nothing to read.
    if (sha === install.commit && path === install.path) {
      return { kind: 'found' as const, sha, digest: install.digest };
    }
    const read = await ports.reader.readFolders(
      source.repository,
      sha,
      [{ path, keep: 'digest' }],
      token,
    );
    if (read.kind !== 'read') return read;
    const [folder] = read.folders;
    return { kind: 'found' as const, sha, digest: folder?.ok ? folder.digest : null };
  });
  return answer.kind === 'found' ? { commit: answer.sha, digest: answer.digest } : null;
}

const isEmpty = (files: PluginFiles) => files.texts.length === 0 && files.binaries.length === 0;

/** A folder read into the plugin an entry lists, or why it is none. */
function pluginFrom(
  folder: FolderRead | undefined,
  entry: MarketplaceEntry,
  at: { repository: string; commit: string; path: string; private: boolean },
): { kind: 'read'; read: ReadEntry } | Refusal {
  if (!folder?.ok) return invalidPlugin(folder?.message ?? 'It was not read.');
  if (isEmpty(folder.files)) {
    return invalidPlugin(
      at.path === ''
        ? 'The repository holds no file.'
        : 'The repository has no such folder at this commit.',
      at.path,
    );
  }
  const read = readPlugin(folder.files, entry);
  if (!read.ok) return { kind: 'invalid-plugin', problems: read.problems };
  const plugin: Plugin = {
    ...read.plugin,
    problems: [...read.plugin.problems, ...folder.leftOut],
  };
  return {
    kind: 'read',
    read: { ...at, files: folder.files, digest: folder.digest, plugin },
  };
}

/**
 * The plugins these entries of one marketplace list, in their order, each read at the commit an
 * install would pin: the marketplace's own for those of its repository, which come from one
 * download, and the one its entry says for each other. `expected` is the commit a person saw: at
 * another, nothing is read and the answer is `moved`.
 */
async function readEntries(
  ports: PluginPorts,
  marketplace: StoredMarketplace,
  entries: readonly MarketplaceEntry[],
  expected?: string,
): Promise<({ kind: 'read'; read: ReadEntry } | Refusal)[]> {
  const { workspaceId } = marketplace;
  const answers = new Map<string, { kind: 'read'; read: ReadEntry } | Refusal>();
  const ownOnes: { entry: MarketplaceEntry; path: string }[] = [];

  for (const entry of entries) {
    const place = placeOf(marketplace, entry);
    if (place.kind === 'unsupported') {
      answers.set(entry.name, invalidPlugin(place.message));
    } else if (place.kind === 'marketplace') {
      if (expected !== undefined && expected !== place.commit) {
        answers.set(entry.name, { kind: 'moved' });
      } else ownOnes.push({ entry, path: place.path });
    } else {
      const { repository, path } = place;
      const answer = await readingRepository(ports, workspaceId, repository, async (token) => {
        let commit = place.sha;
        let name = repository;
        if (commit === null) {
          const found = await ports.reader.resolve(repository, {
            ref: place.ref ?? undefined,
            token,
          });
          if (found.kind !== 'resolved') return found;
          commit = found.resolved.sha;
          name = found.resolved.repository;
        }
        if (expected !== undefined && expected !== commit) return { kind: 'moved' as const };
        const read = await ports.reader.readFolders(name, commit, [{ path, keep: 'files' }], token);
        if (read.kind !== 'read') return read;
        // Anyone can read a repository that was read with no token.
        const at = { repository: name, commit, path, private: token !== undefined };
        return { kind: 'entry' as const, entry: pluginFrom(read.folders[0], entry, at) };
      });
      answers.set(entry.name, asEntry(answer));
    }
  }

  if (ownOnes.length > 0) {
    const { repository, commit } = marketplace;
    const answer = await readingRepository(ports, workspaceId, repository, (token) =>
      ports.reader.readFolders(
        repository,
        commit,
        ownOnes.map(({ path }) => ({ path, keep: 'files' })),
        token,
      ),
    );
    for (const [index, { entry, path }] of ownOnes.entries()) {
      const at = { repository, commit, path, private: marketplace.private };
      answers.set(
        entry.name,
        answer.kind === 'read' ? pluginFrom(answer.folders[index], entry, at) : asEntry(answer),
      );
    }
  }
  return entries.map(
    (entry) => answers.get(entry.name) ?? invalidPlugin('It was not read.'),
  );
}

function asEntry(
  answer:
    | { kind: 'entry'; entry: { kind: 'read'; read: ReadEntry } | Refusal }
    | { kind: 'not-found' }
    | { kind: 'unavailable' }
    | { kind: 'no-such-ref' }
    | { kind: 'moved' }
    | { kind: 'too-large'; message: string },
): { kind: 'read'; read: ReadEntry } | Refusal {
  switch (answer.kind) {
    case 'entry':
      return answer.entry;
    case 'not-found':
    case 'unavailable':
      return refused(answer.kind);
    case 'no-such-ref':
      return invalidPlugin('Its repository has no branch, tag or commit of the name its entry gives.');
    case 'too-large':
      return invalidPlugin(answer.message);
    case 'moved':
      return answer;
  }
}

/** Why a plugin another needs was not installed with it. */
function whyNot(refusal: Refusal): string {
  switch (refusal.kind) {
    case 'repository-not-found':
      return 'Its repository is not one the workspace can read.';
    case 'repository-unavailable':
      return 'GitHub did not answer.';
    case 'moved':
      return 'It is at another commit now.';
    case 'invalid-plugin':
      return refusal.problems[0]?.message ?? 'It could not be read.';
  }
}

const installOf = (
  ports: PluginPorts,
  caller: Caller,
  marketplace: StoredMarketplace,
  name: string,
  read: ReadEntry,
  installId = ports.ids.newId(),
): InstallWithFiles => ({
  install: {
    workspaceId: caller.workspaceId,
    installId,
    marketplaceId: marketplace.marketplaceId,
    name,
    repository: read.repository,
    commit: read.commit,
    path: read.path,
    digest: read.digest,
    plugin: read.plugin,
    installedBy: caller.personId,
    installedAt: nowOf(ports),
  },
  files: read.files,
});

/**
 * The plugins `plugin` needs that the same marketplace lists and the workspace does not have, and
 * what those need in turn, each read once; and the ones that cannot be had, with why.
 */
async function gatherNeeded(
  ports: PluginPorts,
  caller: Caller,
  marketplace: StoredMarketplace,
  all: Everything,
  first: { name: string; plugin: Plugin },
): Promise<{ needed: InstallWithFiles[]; missing: MissingPlugin[] }> {
  const needed: InstallWithFiles[] = [];
  const missing: MissingPlugin[] = [];
  const taken = new Set([first.name]);
  let level = [first];
  while (level.length > 0) {
    const asked = new Map<string, { entry: MarketplaceEntry; by: string }>();
    for (const { name: by, plugin } of level) {
      for (const dependency of plugin.dependencies) {
        const { name } = dependency;
        const state = dependencyState(dependency, marketplace, all);
        if (state.status === 'missing') {
          missing.push({ name, neededBy: by, message: state.message });
          continue;
        }
        const entry = entryOf(marketplace.marketplace, name);
        if (state.status === 'installed' || taken.has(name) || !entry) continue;
        taken.add(name);
        // The first is in `taken` too.
        if (taken.size > DEPENDENCIES_INSTALLED_MAX + 1) {
          const message = `One install brings at most ${DEPENDENCIES_INSTALLED_MAX} plugins with it.`;
          missing.push({ name, neededBy: by, message });
        } else asked.set(name, { entry, by });
      }
    }
    const wanted = [...asked.values()];
    const reads = await readEntries(
      ports,
      marketplace,
      wanted.map(({ entry }) => entry),
    );
    level = [];
    for (const [index, { entry, by }] of wanted.entries()) {
      const answer = reads[index];
      if (answer?.kind === 'read') {
        needed.push(installOf(ports, caller, marketplace, entry.name, answer.read));
        level.push({ name: entry.name, plugin: answer.read.plugin });
      } else if (answer) {
        missing.push({ name: entry.name, neededBy: by, message: whyNot(answer) });
      }
    }
  }
  return { needed, missing };
}

/** The plugins' use cases, on the ports the deployment has. */
export function createPlugins(ports: PluginPorts): Plugins {
  const { store } = ports;

  const everything = async (workspaceId: string): Promise<Everything> => {
    const [marketplaces, installs] = await Promise.all([
      store.marketplaces(workspaceId),
      store.installs(workspaceId),
    ]);
    return { marketplaces, installs };
  };

  const readOne = async (
    marketplace: StoredMarketplace,
    entry: MarketplaceEntry,
    expected?: string,
  ) => {
    const [answer] = await readEntries(ports, marketplace, [entry], expected);
    if (!answer) throw new Error('A plugin that was asked for was not read.');
    return answer;
  };

  return {
    async list(caller) {
      const [all, held] = await Promise.all([
        everything(caller.workspaceId),
        ports.installations.ofWorkspace(caller.workspaceId),
      ]);
      const byId = new Map(all.marketplaces.map((each) => [each.marketplaceId, each]));
      const gitHub = held.length > 0 ? 'connected' : 'not_connected';
      return {
        canManage: mayManageConnections(caller.role),
        gitHub: ports.github === null ? 'not_configured' : gitHub,
        marketplaces: all.marketplaces.map(marketplaceView),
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
      const { workspaceId } = caller;
      const repository = readRepository(asked.repository);
      if (repository === null) {
        const message = 'Enter a GitHub repository, like `sprocket/claude-code-marketplace`.';
        return { kind: 'invalid-marketplace', problems: [{ path: 'repository', message }] };
      }
      const ref = readRef(asked.ref);
      if (!ref.ok) {
        return {
          kind: 'invalid-marketplace',
          problems: [{ path: 'ref', message: ref.message }],
        };
      }
      const held = await store.marketplaces(workspaceId);
      if (held.some((each) => sameRepository(each.repository, repository))) {
        return { kind: 'exists' };
      }
      const now = await readMarketplaceNow(
        ports,
        workspaceId,
        { repository, ref: ref.ref },
        [],
        {},
      );
      if (now.kind !== 'read') return now;
      const marketplace: StoredMarketplace = {
        ...now.read,
        workspaceId,
        marketplaceId: ports.ids.newId(),
        ref: ref.ref,
        addedBy: caller.personId,
        addedAt: nowOf(ports),
      };
      if ((await store.insertMarketplace(marketplace)) === 'exists') return { kind: 'exists' };
      return { kind: 'added', marketplace: marketplaceView(marketplace) };
    },

    async marketplace(caller, marketplaceId) {
      const all = await everything(caller.workspaceId);
      const marketplace = all.marketplaces.find((each) => each.marketplaceId === marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      const canManage = mayManageConnections(caller.role);
      return {
        kind: 'found',
        marketplace: marketplaceDetail(marketplace, all.installs, canManage),
      };
    },

    async refreshMarketplace(caller, marketplaceId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const { workspaceId } = caller;
      const { marketplaces, installs } = await everything(workspaceId);
      const marketplace = marketplaces.find((each) => each.marketplaceId === marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      const now = await readMarketplaceNow(
        ports,
        workspaceId,
        marketplace,
        installs.filter((each) => each.marketplaceId === marketplaceId),
        marketplace.latest,
      );
      if (now.kind !== 'read') return now;
      const saved = await store.saveMarketplaceRead(workspaceId, marketplaceId, now.read);
      if (saved === 'not_found') return { kind: 'marketplace-not-found' };
      return {
        kind: 'refreshed',
        marketplace: marketplaceDetail({ ...marketplace, ...now.read }, installs, true),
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
      const all = await everything(caller.workspaceId);
      const marketplace = all.marketplaces.find((each) => each.marketplaceId === marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      const entry = entryOf(marketplace.marketplace, name);
      if (!entry) return { kind: 'plugin-not-found' };
      const answer = await readOne(marketplace, entry);
      if (answer.kind === 'moved') return { kind: 'repository-unavailable' };
      if (answer.kind !== 'read') return answer;
      const { plugin, files, repository, path, commit } = answer.read;
      const install = all.installs.find(
        (each) => each.marketplaceId === marketplaceId && each.name === name,
      );
      return {
        kind: 'read',
        preview: {
          marketplaceId,
          marketplace: marketplace.marketplace.name,
          name,
          title: titleOf({ name, displayName: plugin.displayName }),
          description: plugin.description,
          ...(plugin.version === undefined ? {} : { version: plugin.version }),
          ...aboutOf(plugin),
          ...partsOf(plugin, files),
          repository,
          path,
          visibility: answer.read.private ? 'private' : 'public',
          commit,
          installId: install?.installId ?? null,
          installedCommit: install?.commit ?? null,
          dependencies: dependenciesOf(plugin, marketplace, all),
          counts: countsOf(plugin),
          problems: plugin.problems,
        },
      };
    },

    async install(caller, marketplaceId, name, sha) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const all = await everything(caller.workspaceId);
      const marketplace = all.marketplaces.find((each) => each.marketplaceId === marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      const entry = entryOf(marketplace.marketplace, name);
      if (!entry) return { kind: 'plugin-not-found' };
      const installed = all.installs.some(
        (each) => each.marketplaceId === marketplaceId && each.name === name,
      );
      if (installed) return { kind: 'already-installed' };
      const answer = await readOne(marketplace, entry, sha);
      if (answer.kind !== 'read') return answer;
      const plugin = installOf(ports, caller, marketplace, name, answer.read);
      const { needed, missing } = await gatherNeeded(ports, caller, marketplace, all, {
        name,
        plugin: answer.read.plugin,
      });
      const written = await store.insertInstalls(plugin, needed);
      switch (written.kind) {
        case 'inserted':
          return {
            kind: 'installed',
            installed: written.installs.map((each) => summaryOf(each, marketplace)),
            missing,
          };
        case 'already_installed':
          return { kind: 'already-installed' };
        case 'marketplace_gone':
          return { kind: 'marketplace-not-found' };
      }
    },

    async plugin(caller, installId) {
      const all = await everything(caller.workspaceId);
      const install = all.installs.find((each) => each.installId === installId);
      const marketplace = all.marketplaces.find(
        (each) => each.marketplaceId === install?.marketplaceId,
      );
      if (!install || !marketplace) return { kind: 'plugin-not-found' };
      const files = await store.filesOf(caller.workspaceId, installId);
      const canManage = mayManageConnections(caller.role);
      return { kind: 'found', plugin: detailOf(install, files, marketplace, all, canManage) };
    },

    async update(caller, installId, sha) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const all = await everything(caller.workspaceId);
      const install = all.installs.find((each) => each.installId === installId);
      const marketplace = all.marketplaces.find(
        (each) => each.marketplaceId === install?.marketplaceId,
      );
      if (!install || !marketplace) return { kind: 'plugin-not-found' };
      const entry = entryOf(marketplace.marketplace, install.name);
      if (!entry) return { kind: 'unlisted' };
      const answer = await readOne(marketplace, entry, sha);
      if (answer.kind !== 'read') return answer;
      const updated = installOf(
        ports,
        caller,
        marketplace,
        install.name,
        answer.read,
        installId,
      );
      const { needed } = await gatherNeeded(ports, caller, marketplace, all, {
        name: install.name,
        plugin: answer.read.plugin,
      });
      const written = await store.replaceInstall(updated, needed);
      if (written === 'not_found') return { kind: 'plugin-not-found' };
      const now = await everything(caller.workspaceId);
      return {
        kind: 'updated',
        plugin: detailOf(updated.install, updated.files, marketplace, now, true),
      };
    },

    async remove(caller, installId) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const all = await everything(caller.workspaceId);
      const install = all.installs.find((each) => each.installId === installId);
      if (!install) return { kind: 'plugin-not-found' };
      const needing = neededBy(install, all);
      if (needing.length > 0) return { kind: 'needed', plugins: named(needing) };
      const removed = await store.removeInstall(caller.workspaceId, installId);
      return removed === 'removed' ? { kind: 'removed' } : { kind: 'plugin-not-found' };
    },
  };
}

/** An installed plugin with the files kept of it, for the code that hands them to an agent run. */
export type InstalledPlugin = {
  installId: string;
  /** The name its marketplace lists it under. */
  name: string;
  /** The marketplace's own name. */
  marketplace: string;
  repository: string;
  commit: string;
  plugin: Plugin;
  files: PluginFiles;
};

/**
 * Every plugin installed for a workspace, with the files kept of each, in their names' order.
 * Nothing is asked of GitHub.
 */
export async function installedPluginFiles(
  ports: { store: Pick<PluginStore, 'marketplaces' | 'installs' | 'allFiles'> },
  workspaceId: string,
): Promise<InstalledPlugin[]> {
  const { store } = ports;
  const installs = await store.installs(workspaceId);
  if (installs.length === 0) return [];
  const [marketplaces, files] = await Promise.all([
    store.marketplaces(workspaceId),
    store.allFiles(workspaceId),
  ]);
  const names = new Map(marketplaces.map((each) => [each.marketplaceId, each.marketplace.name]));
  return installs.map((install) => ({
    installId: install.installId,
    name: install.name,
    marketplace: names.get(install.marketplaceId) ?? '',
    repository: install.repository,
    commit: install.commit,
    plugin: install.plugin,
    files: files.get(install.installId) ?? { texts: [], binaries: [] },
  }));
}
