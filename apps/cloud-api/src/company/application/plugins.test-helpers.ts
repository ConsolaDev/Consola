import { createHash } from 'node:crypto';
import type { GitHubRepository } from '../domain/connections.js';
import type { GitHubApp, GitHubTokenMinter } from './gitHubPorts.js';
import type { FolderRead, RepositoryReader } from './pluginPorts.js';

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
  /** `down`: GitHub answers nothing. `limitedUntil`: its rate limit for reads with no token. */
  const state: { down: boolean; limitedUntil: string | null } = {
    down: false,
    limitedUntil: null,
  };
  const limited = (token: string | undefined) =>
    state.limitedUntil !== null && token === undefined
      ? ({ kind: 'rate-limited', resetsAt: state.limitedUntil, by: 'github' } as const)
      : null;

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
      const token = `ghs_sprocket_${minted.length + 1}`;
      minted.push({ installationId, ...scope });
      const [repositoryId = -1] = scope.repositoryIds;
      tokens.set(token, repositoryId);
      return {
        kind: 'minted',
        token,
        expiresAt: new Date(Date.UTC(2026, 11, 2, 12)),
        repositories: scope.repositoryIds.map((id) => ({ id, fullName: `sprocket/${id}` })),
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
    /** A repository whose `main` holds `files`. */
    repository(
      name: string,
      files: Record<string, string>,
      options: { private?: boolean; coveredBy?: number; formerNames?: string[] } = {},
    ) {
      const sha = commitNamed(`${name} 1`);
      nextId += 1;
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
