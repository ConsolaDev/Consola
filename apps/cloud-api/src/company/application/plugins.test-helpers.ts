import { createHash } from 'node:crypto';
import { readMarketplaceFolder, readPlugin } from '@consola/factory-spec';
import type { Plugin, PluginFiles } from '@consola/factory-spec';
import { NO_SUCH_REF, noFilesWords, placeOf, PRIVATE_ELSEWHERE } from '../../shared/pluginPlace.js';
import { folderKey } from '../../shared/pluginSync.js';
import type { AskedPlace, FolderSource, FolderState } from '../../shared/pluginSync.js';
import type { GitHubRepository } from '../domain/connections.js';
import type { ReadyEntry } from '../domain/plugins.js';
import type { GitHubApp, GitHubTokenMinter } from './gitHubPorts.js';
import type {
  FolderRead,
  PublicAsker,
  PublicKey,
  PublicListing,
  PublicPart,
  PublicPluginCatalog,
  PublicReading,
  RepositoryReader,
  SyncAnswer,
} from './pluginPorts.js';

/** A repository of the fake GitHub. */
export type FakeRepository = {
  id: number;
  /** `owner/name`, as GitHub writes it now. */
  name: string;
  private: boolean;
  /** The names it had, which the API redirects from. */
  formerNames: string[];
  /** Each branch's commit. The default is `main`. */
  branches: Record<string, string>;
  /** Each commit's files. */
  commits: Record<string, Record<string, string>>;
};

export type Asked = {
  what: 'resolve' | 'read';
  repository: string;
  /** The repository the token covers, when one was used. */
  credential: number | null;
  ref?: string | undefined;
  sha?: string;
};

/** A commit's id, 40 hex digits, from a word a test can tell apart. */
export const commitNamed = (word: string): string => createHash('sha1').update(word).digest('hex');

/**
 * GitHub, as the plugins' use cases see it through their ports: repositories with commits, what one
 * installation of Consola's app covers, and the tokens minted. `asked` is every read, in order.
 */
export function fakeGitHub() {
  const repositories: FakeRepository[] = [];
  const covered = new Map<number, number[]>();
  const tokens = new Map<string, number>();
  const asked: Asked[] = [];
  const minted: Array<{ installationId: number; repositoryIds: number[]; permissions: object }> =
    [];
  const revoked: string[] = [];
  let nextId = 900;
  /**
   * `down`: GitHub answers nothing. `limitedUntil`: its rate limit for reads with no token, and
   * `tokensLimitedUntil`: for reads with one, of the repositories in it.
   */
  const state: {
    down: boolean;
    limitedUntil: string | null;
    tokensLimitedUntil: Map<number, string>;
  } = { down: false, limitedUntil: null, tokensLimitedUntil: new Map() };
  const limited = (token: string | undefined) => {
    const resetsAt =
      token === undefined
        ? state.limitedUntil
        : (state.tokensLimitedUntil.get(tokens.get(token) ?? -1) ?? null);
    return resetsAt === null ? null : ({ kind: 'rate-limited', resetsAt } as const);
  };

  const reachable = (found: FakeRepository | undefined, token: string | undefined) =>
    found !== undefined &&
    (!found.private || (token !== undefined && tokens.get(token) === found.id));
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  const reader: RepositoryReader = {
    async resolve(repository, { ref, token }) {
      const credential = token === undefined ? null : (tokens.get(token) ?? -1);
      asked.push({ what: 'resolve', repository, credential, ref });
      if (state.down) return { kind: 'unavailable' };
      const stopped = limited(token);
      if (stopped) return stopped;
      const found =
        repositories.find((each) => same(each.name, repository)) ??
        repositories.find((each) => each.formerNames.some((name) => same(name, repository)));
      if (!found || !reachable(found, token)) return { kind: 'not-found' };
      const named = ref ?? 'main';
      const sha = found.branches[named] ?? (found.commits[named] ? named : undefined);
      if (sha === undefined) return { kind: 'no-such-ref' };
      return {
        kind: 'resolved',
        resolved: {
          id: found.id,
          repository: found.name,
          private: found.private,
          defaultBranch: 'main',
          sha,
        },
      };
    },
    async isPublic(repository) {
      if (state.down) return { kind: 'unavailable' };
      const found = repositories.find(
        (each) => each.name.toLowerCase() === repository.toLowerCase(),
      );
      return found && !found.private ? { kind: 'public', id: found.id } : { kind: 'not-found' };
    },
    async readFolders(repository, sha, folders, token) {
      const credential = token === undefined ? null : (tokens.get(token) ?? -1);
      asked.push({ what: 'read', repository, credential, sha });
      if (state.down) return { kind: 'unavailable' };
      const stopped = limited(token);
      if (stopped) return stopped;
      const found = repositories.find((each) => same(each.name, repository));
      const files = found?.commits[sha];
      if (!found || !files || !reachable(found, token)) return { kind: 'not-found' };
      return {
        kind: 'read',
        folders: folders.map(({ path, keep }): FolderRead => {
          const inside = Object.entries(files)
            .filter(([file]) => path === '' || file.startsWith(`${path}/`))
            .map(([file, content]) => ({
              path: path === '' ? file : file.slice(path.length + 1),
              content,
            }))
            .sort((a, b) => (a.path < b.path ? -1 : 1));
          return {
            ok: true,
            digest: createHash('sha256').update(JSON.stringify(inside)).digest('hex'),
            files: { texts: keep === 'files' ? inside : [], binaries: [] },
            leftOut: [],
          };
        }),
      };
    },
  };

  const github: Pick<GitHubApp, 'repositoriesOf'> & GitHubTokenMinter = {
    async repositoriesOf(installationId) {
      if (state.down) return { kind: 'unavailable' };
      const ids = covered.get(installationId) ?? [];
      return {
        kind: 'listed',
        repositories: repositories
          .filter((each) => ids.includes(each.id))
          .map(
            (each): GitHubRepository => ({
              id: each.id,
              fullName: each.name,
              private: each.private,
              url: `https://github.com/${each.name}`,
            }),
          ),
      };
    },
    async mintToken(installationId, scope) {
      if (state.down) return { kind: 'unavailable' };
      const ids = covered.get(installationId) ?? [];
      if (scope.repositoryIds.some((id) => !ids.includes(id))) return { kind: 'refused' };
      const token = `ghs_sprocket_${minted.length + 1}`;
      minted.push({ installationId, ...scope });
      const [repositoryId = -1] = scope.repositoryIds;
      tokens.set(token, repositoryId);
      return {
        kind: 'minted',
        token,
        expiresAt: new Date(Date.UTC(2026, 11, 2, 12)),
        repositories: scope.repositoryIds.map((id) => {
          const found = repositories.find((each) => each.id === id);
          return { id, fullName: found?.name ?? `sprocket/${id}` };
        }),
        permissions: { ...scope.permissions, metadata: 'read' },
      };
    },
    async revokeToken(token) {
      revoked.push(token);
      tokens.delete(token);
    },
  };

  return {
    reader,
    github,
    asked,
    minted,
    revoked,
    state,
    /** The repositories each installation covers, by their ids. */
    covered,
    /** A repository whose `main` holds `files`. */
    repository(
      name: string,
      files: Record<string, string>,
      options: { private?: boolean; coveredBy?: number; formerNames?: string[]; id?: number } = {},
    ) {
      const sha = commitNamed(`${name} 1`);
      nextId = options.id ?? nextId + 1;
      const made: FakeRepository = {
        id: nextId,
        name,
        private: options.private ?? false,
        formerNames: options.formerNames ?? [],
        branches: { main: sha },
        commits: { [sha]: files },
      };
      repositories.push(made);
      if (options.coveredBy !== undefined) {
        covered.set(options.coveredBy, [...(covered.get(options.coveredBy) ?? []), made.id]);
      }
      return {
        repository: made,
        sha,
        /** Moves a branch to a new commit that holds `next`. */
        push(next: Record<string, string>, branch = 'main'): string {
          const pushed = commitNamed(`${name} ${Object.keys(made.commits).length + 1}`);
          made.commits[pushed] = next;
          made.branches[branch] = pushed;
          return pushed;
        },
      };
    },
    /** What was asked since the last time this was. */
    askedSince(): Asked[] {
      return asked.splice(0, asked.length);
    },
  };
}

export type FakeGitHub = ReturnType<typeof fakeGitHub>;

/**
 * What a test says of the fake catalog's reading: `isLazy`, a plugin is read as someone opens it, as
 * in the real one, and otherwise with its list; `answers`, how opening a plugin goes, by its name;
 * `askers`, who each read was counted for; `parts`, how much of each list was read; and `isStale`, no
 * repository was found public lately.
 */
export type FakeCatalogState = {
  isLazy: boolean;
  answers: Map<string, PublicReading>;
  askers: PublicAsker[];
  parts: PublicPart[];
  isStale: boolean;
};

/**
 * The public plugin catalog, as company sees it through its port, over the fake GitHub: it reads
 * with no credential and keeps in memory what it read, for every workspace. The real one, with its
 * limits and its tables, is another part, with tests of its own; the app's tests run both together.
 */
export function fakeCatalog(
  gitHub: Pick<ReturnType<typeof fakeGitHub>, 'reader'>,
  state: FakeCatalogState = {
    isLazy: false,
    answers: new Map(),
    askers: [],
    parts: [],
    isStale: false,
  },
) {
  /** The plugins someone opened, where nothing is read until then. */
  const opened = new Set<string>();
  type Kept = { listing: PublicListing; ready: Map<string, Omit<ReadyEntry, 'home'>> };
  const kept = new Map<string, Kept>();
  const contents = new Map<string, { digest: string; files: PluginFiles }>();
  const { reader } = gitHub;
  const textOf = (key: PublicKey) => `${key.repositoryId} ${key.ref ?? ''} ${key.path}`;
  const isRead = (key: PublicKey, name: string) =>
    !state.isLazy || opened.has(`${textOf(key)} ${name}`);

  async function keep(repository: string, commit: string, path: string): Promise<FolderState> {
    const read = await reader.readFolders(repository, commit, [{ path, keep: 'files' }]);
    if (read.kind !== 'read') return { state: 'refused', problem: PRIVATE_ELSEWHERE };
    const [folder] = read.folders;
    if (!folder?.ok) return { state: 'refused', problem: folder?.message ?? '' };
    contents.set(folderKey({ repository, commit, path }), folder);
    const bytes = folder.files.texts.reduce((total, file) => total + file.content.length, 0);
    return { state: 'read', digest: folder.digest, bytes };
  }

  async function place(repository: string, ref: string | null, path: string): Promise<AskedPlace> {
    const found = await reader.resolve(repository, { ref: ref ?? undefined });
    if (found.kind === 'not-found') return { kind: 'refused', problem: PRIVATE_ELSEWHERE };
    if (found.kind === 'no-such-ref') return { kind: 'refused', problem: NO_SUCH_REF };
    if (found.kind !== 'resolved') return found;
    const { repository: named, sha } = found.resolved;
    return { kind: 'folder', folder: { home: 'public', repository: named, commit: sha, path } };
  }

  async function sync(repository: string, asked: string | null, path: string, onlyId?: number) {
    const found = await reader.resolve(repository, { ref: asked ?? undefined });
    if (found.kind === 'no-such-ref') {
      return { kind: 'invalid' as const, problems: [{ path: '', message: NO_SUCH_REF }] };
    }
    if (found.kind !== 'resolved') return found;
    const { id, repository: named, sha, defaultBranch } = found.resolved;
    const ref = asked === defaultBranch ? null : asked;
    if (onlyId !== undefined && id !== onlyId) return { kind: 'not-found' } as const;
    const manifests = path === '' ? '.claude-plugin' : `${path}/.claude-plugin`;
    const read = await reader.readFolders(named, sha, [{ path: manifests, keep: 'files' }]);
    if (read.kind === 'too-large') return { kind: 'unavailable' } as const;
    if (read.kind !== 'read') return read;
    const [folder] = read.folders;
    const list = folder?.ok ? readMarketplaceFolder(folder.files) : null;
    if (!list?.ok) return { kind: 'invalid' as const, problems: list?.problems ?? [] };
    if (path !== '') {
      const own = list.marketplace.plugins.map((entry) => ({
        ...entry,
        source: { kind: 'path' as const, path },
      }));
      list.marketplace = { ...list.marketplace, name: `${named}/${path}`, plugins: own };
    }
    const ready: Kept['ready'] = new Map();
    const entries: PublicListing['entries'] = {};
    for (const entry of list.marketplace.plugins) {
      const { name } = entry;
      const at = placeOf({ repository: named, commit: sha, ref }, entry.source);
      const refuse = (problem: string, commit: string | null = null) => {
        entries[name] = { state: 'refused', problem, commit };
      };
      if (at.kind === 'unsupported') {
        refuse(at.message);
        continue;
      }
      const from = at.kind === 'own' ? named : at.repository;
      const asked: AskedPlace =
        at.sha === null
          ? await place(from, at.ref, at.path)
          : {
              kind: 'folder',
              folder: { home: 'public', repository: from, commit: at.sha, path: at.path },
            };
      if (asked.kind === 'refused') refuse(asked.problem);
      if (asked.kind !== 'folder') continue;
      const { home: _home, ...key } = asked.folder;
      const state = await keep(key.repository, key.commit, key.path);
      const files = contents.get(folderKey(key))?.files;
      if (state.state === 'refused') refuse(state.problem, key.commit);
      else if (!files || files.texts.length === 0) refuse(noFilesWords(key.path), key.commit);
      else {
        const parsed = readPlugin(files, entry);
        if (!parsed.ok) refuse(parsed.problems[0]?.message ?? '', key.commit);
        else {
          const pinned = { ...key, digest: state.digest };
          entries[name] = { state: 'ready', ...pinned, isOffered: true };
          ready.set(name, {
            ...pinned,
            bytes: state.state === 'read' ? state.bytes : 0,
            summary: parsed.plugin satisfies Plugin,
          });
        }
      }
    }
    const listing: PublicListing = {
      repositoryId: id,
      repository: named,
      ref,
      path,
      commit: sha,
      readAt: '2026-12-02T09:00:00.000Z',
      marketplace: list.marketplace,
      pluginCount: list.marketplace.plugins.length,
      problems: list.problems,
      entries,
      sync: {
        state: 'ok',
        problem: null,
        syncedAt: '2026-12-02T09:00:00.000Z',
        syncedCommit: sha,
        nextSyncAt: '2026-12-03T09:00:00.000Z',
        startedAt: '2026-12-02T09:00:00.000Z',
      },
    };
    kept.set(textOf(listing), { listing, ready });
    return { kind: 'kept', listing } as const;
  }

  const failed = (
    failure: Extract<SyncAnswer, { kind: 'failed' }>['failure'],
    key: PublicKey,
  ): SyncAnswer => {
    const known = kept.get(textOf(key));
    if (known) {
      known.listing = { ...known.listing, sync: { ...known.listing.sync, state: 'failed' } };
    }
    return { kind: 'failed', failure };
  };

  const source: FolderSource<PluginFiles> = {
    known: async () => ({
      states: new Map<string, FolderState>(),
      unasked: new Set<string>(),
      stop: null,
    }),
    async read(folders) {
      const states = new Map<string, FolderState>();
      for (const { repository, commit, path } of folders) {
        states.set(folderKey({ repository, commit, path }), await keep(repository, commit, path));
      }
      return { kind: 'stored', states };
    },
    files: async (folder) => contents.get(folderKey(folder))?.files ?? null,
  };

  const catalog: PublicPluginCatalog = {
    async lookUp(repository, ref, path, asker) {
      state.askers.push(asker);
      const answer = await sync(repository, ref, path);
      if (answer.kind !== 'kept') return answer;
      const { repositoryId, repository: named } = answer.listing;
      const key = { repositoryId, ref: answer.listing.ref, path };
      const { commit } = answer.listing;
      const found = { kind: 'found' as const, ...key, repository: named, name: null, commit };
      return { ...found, synced: Promise.resolve() };
    },
    async read(key, name, asker) {
      state.askers.push(asker);
      const said = state.answers.get(name);
      if (said) return said;
      opened.add(`${textOf(key)} ${name}`);
      const entry = kept.get(textOf(key))?.listing.entries[name];
      if (entry?.state === 'refused') return { state: 'refused', problem: entry.problem };
      return { state: entry ? 'ready' : 'reading' };
    },
    async refresh({ repository, ...key }, asker) {
      state.askers.push(asker);
      const named = kept.get(textOf(key))?.listing.repository ?? repository;
      const answer = await sync(named, key.ref, key.path, key.repositoryId);
      if (answer.kind === 'kept') return { kind: 'synced', cut: false };
      return answer.kind === 'invalid' ? answer : failed(answer, key);
    },
    listings: async (parts) => {
      state.parts.push(...parts);
      return parts.flatMap(({ names, ...key }) => {
        const listing = kept.get(textOf(key))?.listing;
        if (!listing) return [];
        const isAsked = (name: string) => names === null || names.includes(name);
        const { plugins } = listing.marketplace;
        const entries = Object.fromEntries(
          Object.entries(listing.entries).filter(([name]) => isRead(key, name) && isAsked(name)),
        );
        const marketplace = {
          ...listing.marketplace,
          plugins: plugins.filter(({ name }) => isAsked(name)),
        };
        return [{ ...listing, marketplace, pluginCount: plugins.length, entries }];
      });
    },
    async ready(key, names, commit) {
      const found = kept.get(textOf(key));
      if (found?.listing.commit !== commit) return new Map();
      return new Map(
        [...found.ready].filter(([name]) => names.includes(name) && isRead(key, name)),
      );
    },
    async installable(key, names, commit, held) {
      const has = new Set(held.map(folderKey));
      const ready = await catalog.ready(key, names, commit);
      return new Map([...ready].filter(([, each]) => !state.isStale || has.has(folderKey(each))));
    },
    async files(key) {
      const found = contents.get(folderKey(key));
      return found?.digest === key.digest ? found.files : null;
    },
    // The real one's own rule, which its tests hold: here, all of them.
    offered: async (keys) => new Set(keys.map(folderKey)),
    publicReads(asker) {
      state.askers.push(asker);
      return { place, source };
    },
  };
  return catalog;
}

/** A marketplace's file, of plugins in folders of its own unless one says otherwise. */
export const marketplaceFile = (
  plugins: ReadonlyArray<{ name: string } & Record<string, unknown>>,
  name = 'sprocket-tools',
): string =>
  JSON.stringify({
    name,
    description: 'Plugins of Sprocket.',
    owner: { name: 'Sprocket' },
    plugins: plugins.map((plugin) => ({ source: `./plugins/${plugin.name}`, ...plugin })),
  });

/** A plugin's files under `folder`: a manifest, and one skill of its own name. */
export const pluginFilesAt = (
  folder: string,
  name: string,
  manifest: Record<string, unknown> = {},
  skill = `Use ${name}.`,
): Record<string, string> => {
  const at = folder === '' ? '' : `${folder}/`;
  return {
    [`${at}.claude-plugin/plugin.json`]: JSON.stringify({
      name,
      description: `The ${name} plugin.`,
      ...manifest,
    }),
    [`${at}skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: ${skill}\n---\n${skill}\n`,
  };
};
