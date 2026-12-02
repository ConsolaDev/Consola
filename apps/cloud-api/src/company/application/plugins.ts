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
  changesBetween,
  connectable,
  dependencyState,
  DEPENDENCIES_INSTALLED_MAX,
  entryOf,
  isSha,
  mayReadMarketplace,
  neededBy,
  placeOf,
  PRIVATE_ELSEWHERE,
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
import { readingAgain, readingMarketplace, readingNewMarketplace } from './pluginRepositories.js';
import type { OpenedRepository, RepositoryAccessPorts } from './pluginRepositories.js';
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
 * A workspace's agent plugins (CON-268): the GitHub repositories it reads plugins from, and the
 * plugins installed from them. Every member reads; only owners and admins change anything
 * (`mayManageConnections`). A use case answers in the order it checks: the caller's role (a member
 * is refused before anything is read), the marketplace or the install, what was sent, what GitHub
 * answers, then what the store finds.
 *
 * GitHub is asked only when a person adds or refreshes a marketplace, or previews, installs or
 * updates a plugin; a page's load never asks it. A workspace's own credential reads only a
 * marketplace's own repository, and a private one only for who may manage it, checked before
 * anything is read (`pluginRepositories.ts`); a plugin in another repository is read as anyone
 * could.
 *
 * What is installed is exactly what a person saw: a preview names every plugin with its commit, and
 * the marketplace's own, and an install or update is of exactly those or writes nothing (`moved`).
 * It stays so until they update it. Every text is untrusted, and none is logged.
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

type Resolved = Awaited<ReturnType<RepositoryReader['resolve']>>;

/**
 * What each ref of each repository names, asked once for one request, so every plugin of it is read
 * at one commit even when the ref moves meanwhile.
 */
function resolvedOnce(ports: PluginPorts) {
  const asked = new Map<string, Promise<Resolved>>();
  return (repository: string, ref: string | null, token: string | undefined): Promise<Resolved> => {
    const key = `${token === undefined ? 'anyone' : 'own'} ${repository.toLowerCase()} ${ref ?? ''}`;
    const known = asked.get(key);
    if (known) return known;
    const asking = ports.reader.resolve(repository, { ref: ref ?? undefined, token });
    asked.set(key, asking);
    return asking;
  };
}

type ResolveOnce = ReturnType<typeof resolvedOnce>;

/**
 * Reads a marketplace's repository, and what it holds now for each of `installs`, the plugins
 * installed from it: those of its own repository from the same download, the others from theirs.
 * `before` is the marketplace when it is read again, and null when it is being added.
 */
async function readMarketplaceNow(
  ports: PluginPorts,
  workspaceId: string,
  at: { repository: string; ref: string | null },
  before: StoredMarketplace | null,
  installs: readonly PluginInstall[],
): Promise<MarketplaceNow> {
  const readAt = nowOf(ports);
  // A folder is read where the install's is: one that moved reads as changed.
  const own = installs.filter((each) => sameRepository(each.repository, at.repository));
  const paths = [...new Set(own.map((each) => each.path))];
  const read = async ({ repository: name, token, repositoryId }: OpenedRepository) => {
    const found = await ports.reader.resolve(name, { ref: at.ref ?? undefined, token });
    if (found.kind !== 'resolved') return found;
    const { id, repository, sha } = found.resolved;
    // Another repository has the name now, or the name leads to another one.
    if (repositoryId !== null && id !== repositoryId) return { kind: 'not-found' as const };
    const wanted: WantedFolder[] = [
      { path: MANIFESTS, keep: 'files' },
      ...paths.map((path): WantedFolder => ({ path, keep: 'digest' })),
    ];
    const folders = await ports.reader.readFolders(repository, sha, wanted, token);
    return folders.kind === 'read' ? { ...folders, resolved: found.resolved } : folders;
  };
  const answer = await (before
    ? readingAgain(ports, before, read)
    : readingNewMarketplace(ports, workspaceId, at.repository, read));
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
  const { id, repository, sha } = answer.resolved;

  const digests = new Map(
    paths.map((path, index) => {
      const folder = folders[index];
      return [path, folder?.ok ? folder.digest : null];
    }),
  );
  const latest: Record<string, LatestOfPlugin> = {};
  const problems = [...parsed.problems];
  const resolve = resolvedOnce(ports);
  for (const install of installs) {
    const entry = entryOf(marketplace, install.name);
    if (!entry || entry.source.kind === 'unsupported') continue;
    if (entry.source.kind === 'path') {
      const here = entry.source.path === install.path && own.includes(install);
      latest[install.name] = {
        commit: sha,
        digest: here ? (digests.get(install.path) ?? null) : null,
      };
      continue;
    }
    const found = await latestElsewhere(ports, resolve, install, entry.source);
    if (found) latest[install.name] = found;
    else {
      const kept = before?.latest[install.name];
      if (kept) latest[install.name] = kept;
      problems.push({
        path: MARKETPLACE_PATH,
        message: `Consola could not read whether \`${install.name}\` has an update.`,
      });
    }
  }
  return {
    kind: 'read',
    read: {
      repository,
      repositoryId: id,
      private: answer.resolved.private,
      commit: sha,
      readAt,
      marketplace,
      problems,
      latest,
    },
  };
}

/**
 * What a GitHub repository an entry names holds now for an installed plugin, or null when anyone
 * cannot read it: never with a credential.
 */
async function latestElsewhere(
  ports: PluginPorts,
  resolve: ResolveOnce,
  install: PluginInstall,
  source: Extract<MarketplaceEntry['source'], { kind: 'github' }>,
): Promise<LatestOfPlugin | null> {
  const { path = '' } = source;
  let { repository, sha } = source;
  if (sha === undefined) {
    const found = await resolve(repository, source.ref ?? null, undefined);
    if (found.kind !== 'resolved') return null;
    ({ repository, sha } = found.resolved);
  }
  // The commit it is at holds the files it has: nothing to read.
  if (sha === install.commit && path === install.path) {
    return { commit: sha, digest: install.digest };
  }
  const read = await ports.reader.readFolders(repository, sha, [{ path, keep: 'digest' }]);
  if (read.kind !== 'read') return null;
  const [folder] = read.folders;
  return { commit: sha, digest: folder?.ok ? folder.digest : null };
}

const isEmpty = (files: PluginFiles) => files.texts.length === 0 && files.binaries.length === 0;

type EntryAnswer = { kind: 'read'; read: ReadEntry } | Refusal;

/** A folder read into the plugin an entry lists, or why it is none. */
function pluginFrom(
  folder: FolderRead | undefined,
  entry: MarketplaceEntry,
  at: { repository: string; commit: string; path: string; private: boolean },
): EntryAnswer {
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
  return { kind: 'read', read: { ...at, files: folder.files, digest: folder.digest, plugin } };
}

/** A plugin to read: at the commit it was approved at, or the one its entry says with none. */
type WantedEntry = { entry: MarketplaceEntry; approved: string | undefined };

/**
 * The commit to read, or null to ask which the ref names: `moved` when what was approved is no
 * commit, or not the one the entry pins.
 */
function commitToRead(
  sha: string | null,
  approved: string | undefined,
): { ok: true; commit: string | null } | { ok: false } {
  if (approved === undefined) return { ok: true, commit: sha };
  if (!isSha(approved) || (sha !== null && sha !== approved)) return { ok: false };
  return { ok: true, commit: approved };
}

const NO_SUCH_REF = 'Its repository has no branch, tag or commit of the name its entry gives.';

/** A plugin in another repository than its marketplace's: read as anyone could, and only so. */
async function readElsewhere(
  ports: PluginPorts,
  resolve: ResolveOnce,
  { entry, approved }: WantedEntry,
  place: { repository: string; sha: string | null; ref: string | null; path: string },
): Promise<EntryAnswer> {
  const { path } = place;
  const toRead = commitToRead(place.sha, approved);
  if (!toRead.ok) return { kind: 'moved' };
  let { commit } = toRead;
  let { repository } = place;
  if (commit === null) {
    const found = await resolve(repository, place.ref, undefined);
    switch (found.kind) {
      case 'resolved':
        commit = found.resolved.sha;
        ({ repository } = found.resolved);
        break;
      case 'not-found':
        return invalidPlugin(PRIVATE_ELSEWHERE);
      case 'no-such-ref':
        return invalidPlugin(NO_SUCH_REF);
      case 'unavailable':
        return refused('unavailable');
    }
  }
  const read = await ports.reader.readFolders(repository, commit, [{ path, keep: 'files' }]);
  switch (read.kind) {
    case 'read':
      return pluginFrom(read.folders[0], entry, { repository, commit, path, private: false });
    case 'not-found':
      return invalidPlugin(PRIVATE_ELSEWHERE);
    case 'too-large':
      return invalidPlugin(read.message);
    case 'unavailable':
      return refused('unavailable');
  }
}

type WantedOfOwn = WantedEntry & { path: string; sha: string | null; ref: string | null };

/** The plugins in a marketplace's own repository, with one download for each commit of it. */
async function readOwn(
  ports: PluginPorts,
  resolve: ResolveOnce,
  marketplace: StoredMarketplace,
  wanted: readonly WantedOfOwn[],
  answers: Map<string, EntryAnswer>,
): Promise<void> {
  const readAll = async ({ repository, token, repositoryId }: OpenedRepository) => {
    const byCommit = new Map<string, WantedOfOwn[]>();
    for (const each of wanted) {
      const toRead = commitToRead(each.sha, each.approved);
      if (!toRead.ok) {
        answers.set(each.entry.name, { kind: 'moved' });
        continue;
      }
      let { commit } = toRead;
      if (commit === null) {
        const found = await resolve(repository, each.ref, token);
        if (found.kind === 'no-such-ref') {
          answers.set(each.entry.name, invalidPlugin(NO_SUCH_REF));
          continue;
        }
        if (found.kind !== 'resolved') return found;
        if (found.resolved.id !== repositoryId) return { kind: 'not-found' as const };
        commit = found.resolved.sha;
      }
      const sameCommit = byCommit.get(commit);
      if (sameCommit) sameCommit.push(each);
      else byCommit.set(commit, [each]);
    }
    for (const [commit, entries] of byCommit) {
      const read = await ports.reader.readFolders(
        repository,
        commit,
        entries.map(({ path }) => ({ path, keep: 'files' })),
        token,
      );
      if (read.kind === 'not-found' || read.kind === 'unavailable') return read;
      for (const [index, { entry, path }] of entries.entries()) {
        const at = { repository, commit, path, private: token !== undefined };
        answers.set(
          entry.name,
          read.kind === 'read'
            ? pluginFrom(read.folders[index], entry, at)
            : invalidPlugin(read.message),
        );
      }
    }
    return { kind: 'done' as const };
  };
  const answer = await readingMarketplace(ports, marketplace, readAll);
  if (answer.kind === 'done') return;
  for (const { entry } of wanted) {
    if (!answers.has(entry.name)) answers.set(entry.name, refused(answer.kind));
  }
}

/** The plugins these entries of one marketplace list, by name, each read at one commit. */
async function readEntries(
  ports: PluginPorts,
  resolve: ResolveOnce,
  marketplace: StoredMarketplace,
  wanted: readonly WantedEntry[],
): Promise<Map<string, EntryAnswer>> {
  const answers = new Map<string, EntryAnswer>();
  const own: WantedOfOwn[] = [];
  for (const each of wanted) {
    const place = placeOf(marketplace, each.entry);
    if (place.kind === 'unsupported') answers.set(each.entry.name, invalidPlugin(place.message));
    else if (place.kind === 'own') own.push({ ...each, ...place });
    else answers.set(each.entry.name, await readElsewhere(ports, resolve, each, place));
  }
  if (own.length > 0) await readOwn(ports, resolve, marketplace, own, answers);
  return answers;
}

/** A plugin to be installed, with the name of the one that needs it. */
type PlannedPlugin = { name: string; neededBy: string | null; read: ReadEntry };

type Plan = { kind: 'planned'; plugins: PlannedPlugin[]; missing: MissingPlugin[] } | Refusal;

/**
 * Everything installing `first` brings: it, then the plugins it needs that the same marketplace
 * lists and the workspace does not have, and what those need in turn, each read once; and the ones
 * that cannot be had, with why.
 *
 * With an approval, each is read at exactly the commit it was approved at, and the plan is exactly
 * what was approved or `moved`: not of another reading of the marketplace, with no plugin more, none
 * fewer and none at another commit, and none that could not be had when it was approved and can be
 * now. Whatever GitHub did not answer makes the plan unanswered, never shorter.
 */
async function planOf(
  ports: PluginPorts,
  marketplace: StoredMarketplace,
  all: Everything,
  first: MarketplaceEntry,
  approval?: PluginApproval,
): Promise<Plan> {
  const approvedFor = (name: string): string | undefined =>
    approval && Object.hasOwn(approval.commits, name) ? approval.commits[name] : undefined;
  if (approval && approval.marketplaceCommit !== marketplace.commit) return { kind: 'moved' };
  if (approval && approvedFor(first.name) === undefined) return { kind: 'moved' };

  const resolve = resolvedOnce(ports);
  const read = (entries: readonly MarketplaceEntry[]) =>
    readEntries(
      ports,
      resolve,
      marketplace,
      entries.map((entry) => ({ entry, approved: approvedFor(entry.name) })),
    );
  const main = (await read([first])).get(first.name) ?? invalidPlugin('It was not read.');
  if (main.kind !== 'read') return main;

  const plugins: PlannedPlugin[] = [{ name: first.name, neededBy: null, read: main.read }];
  const missing: MissingPlugin[] = [];
  const taken = new Set([first.name]);
  let level = plugins;
  while (level.length > 0) {
    const asked = new Map<string, { entry: MarketplaceEntry; by: string }>();
    for (const { name: by, read: needing } of level) {
      for (const dependency of needing.plugin.dependencies) {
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
    const answers = await read([...asked.values()].map(({ entry }) => entry));
    level = [];
    for (const [name, { by }] of asked) {
      const answer = answers.get(name) ?? invalidPlugin('It was not read.');
      if (answer.kind === 'repository-unavailable') return answer;
      const wasApproved = approvedFor(name) !== undefined;
      if (approval && wasApproved !== (answer.kind === 'read')) return { kind: 'moved' };
      if (answer.kind === 'read') level.push({ name, neededBy: by, read: answer.read });
      else missing.push({ name, neededBy: by, message: whyNot(answer) });
    }
    plugins.push(...level);
  }
  if (approval && Object.keys(approval.commits).length !== plugins.length) {
    return { kind: 'moved' };
  }
  return { kind: 'planned', plugins, missing };
}

/** Why a plugin another needs is not installed with it. */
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

function previewedPlugin(
  { name, neededBy: by, read }: PlannedPlugin,
  marketplace: StoredMarketplace,
  all: Everything,
): PreviewedPlugin {
  const { plugin, files, repository, path, commit } = read;
  return {
    name,
    title: titleOf({ name, displayName: plugin.displayName }),
    description: plugin.description,
    ...(plugin.version === undefined ? {} : { version: plugin.version }),
    ...aboutOf(plugin),
    ...partsOf(plugin, files),
    neededBy: by,
    repository,
    path,
    visibility: read.private ? 'private' : 'public',
    commit,
    dependencies: dependenciesOf(plugin, marketplace, all),
    counts: countsOf(plugin),
    problems: plugin.problems,
  };
}

/** What a preview says of a plan, whoever reads it. */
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
    marketplace: marketplace.marketplace.name,
    marketplaceCommit: marketplace.commit,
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
  { name, read }: PlannedPlugin,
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
      const at = { repository, ref: ref.ref };
      const now = await readMarketplaceNow(ports, workspaceId, at, null, []);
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
        marketplace,
        installs.filter((each) => each.marketplaceId === marketplaceId),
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
      if (!mayReadMarketplace(caller.role, marketplace)) return { kind: 'not-allowed' };
      const entry = entryOf(marketplace.marketplace, name);
      if (!entry) return { kind: 'plugin-not-found' };
      const plan = await planOf(ports, marketplace, all, entry);
      // Only what was approved can have moved.
      if (plan.kind === 'moved') return { kind: 'repository-unavailable' };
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
      const all = await everything(caller.workspaceId);
      const marketplace = all.marketplaces.find((each) => each.marketplaceId === marketplaceId);
      if (!marketplace) return { kind: 'marketplace-not-found' };
      const entry = entryOf(marketplace.marketplace, name);
      if (!entry) return { kind: 'plugin-not-found' };
      const installed = all.installs.some(
        (each) => each.marketplaceId === marketplaceId && each.name === name,
      );
      if (installed) return { kind: 'already-installed' };
      const plan = await planOf(ports, marketplace, all, entry, approval);
      if (plan.kind !== 'planned') return plan;
      const [plugin, ...needed] = plan.plugins.map((each) =>
        installOf(ports, caller, marketplace, each),
      );
      if (!plugin) throw new Error('A plan of no plugin.');
      switch (await store.insertInstalls(plugin, needed, approval.marketplaceCommit)) {
        case 'inserted':
          return {
            kind: 'installed',
            installed: [plugin, ...needed].map(({ install }) => summaryOf(install, marketplace)),
            missing: plan.missing,
          };
        case 'already_installed':
          return { kind: 'already-installed' };
        case 'changed':
          return { kind: 'moved' };
      }
    },

    async plugin(caller, installId) {
      const all = await everything(caller.workspaceId);
      const found = installAndMarketplace(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { install, marketplace } = found;
      const files = await store.filesOf(caller.workspaceId, installId);
      const canManage = mayManageConnections(caller.role);
      return { kind: 'found', plugin: detailOf(install, files, marketplace, all, canManage) };
    },

    async previewUpdate(caller, installId) {
      const all = await everything(caller.workspaceId);
      const found = installAndMarketplace(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { install, marketplace } = found;
      if (!mayReadMarketplace(caller.role, marketplace)) return { kind: 'not-allowed' };
      const entry = entryOf(marketplace.marketplace, install.name);
      if (!entry) return { kind: 'unlisted' };
      const plan = await planOf(ports, marketplace, all, entry);
      if (plan.kind === 'moved') return { kind: 'repository-unavailable' };
      if (plan.kind !== 'planned') return plan;
      const [next] = plan.plugins;
      if (!next) throw new Error('A plan of no plugin.');
      const before = {
        plugin: install.plugin,
        files: await store.filesOf(caller.workspaceId, installId),
      };
      return {
        kind: 'read',
        preview: {
          ...previewOf(caller, marketplace, all, install.name, plan),
          installId,
          from: install.commit,
          to: next.read.commit,
          changes: changesBetween(before, next.read),
        },
      };
    },

    async update(caller, installId, approval) {
      if (!mayManageConnections(caller.role)) return { kind: 'not-allowed' };
      const all = await everything(caller.workspaceId);
      const found = installAndMarketplace(all, installId);
      if (!found) return { kind: 'plugin-not-found' };
      const { install, marketplace } = found;
      const entry = entryOf(marketplace.marketplace, install.name);
      if (!entry) return { kind: 'unlisted' };
      const plan = await planOf(ports, marketplace, all, entry, approval);
      if (plan.kind !== 'planned') return plan;
      const [next, ...newlyNeeded] = plan.plugins;
      if (!next) throw new Error('A plan of no plugin.');
      const updated = installOf(ports, caller, marketplace, next, installId);
      const added = newlyNeeded.map((each) => installOf(ports, caller, marketplace, each));
      const written = await store.replaceInstall(updated, added, {
        from: install.commit,
        marketplaceCommit: approval.marketplaceCommit,
      });
      if (written === 'changed') return { kind: 'moved' };
      return {
        kind: 'updated',
        updated: [summaryOf(updated.install, marketplace)],
        added: added.map((each) => summaryOf(each.install, marketplace)),
        missing: plan.missing,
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
