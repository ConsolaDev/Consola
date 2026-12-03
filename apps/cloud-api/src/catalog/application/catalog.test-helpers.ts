import { createHash } from 'node:crypto';
import type { FolderRead, PublicRepositoryReader } from './ports.js';

type FakeRepository = {
  id: number;
  name: string;
  formerNames: string[];
  private: boolean;
  main: string;
  commits: Record<string, Record<string, string>>;
};

/** GitHub as anyone sees it: repositories with commits, and every read asked of it, in order. */
export function fakePublicGitHub() {
  const repositories: FakeRepository[] = [];
  const asked: string[] = [];
  let nextId = 100;
  const state: {
    down: boolean;
    limitedUntil: string | null;
    /** Repositories whose downloads GitHub does not answer. */
    unanswered: Set<string>;
    /** Waited for before each download, so a test can hold a sync in the middle. */
    gate: Promise<void> | null;
  } = { down: false, limitedUntil: null, unanswered: new Set(), gate: null };
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  const reader: PublicRepositoryReader = {
    async resolve(repository, ref) {
      asked.push(`resolve ${repository}${ref === null ? '' : `@${ref}`}`);
      if (state.down) return { kind: 'unavailable' };
      if (state.limitedUntil !== null) {
        return { kind: 'rate-limited', resetsAt: state.limitedUntil };
      }
      const found =
        repositories.find((each) => same(each.name, repository)) ??
        repositories.find((each) => each.formerNames.some((name) => same(name, repository)));
      if (!found || found.private) return { kind: 'not-found' };
      const isMain = ref === null || ref === 'main';
      const sha = isMain ? found.main : ref in found.commits ? ref : undefined;
      if (sha === undefined) return { kind: 'no-such-ref' };
      const { id, name } = found;
      return {
        kind: 'resolved',
        resolved: { id, repository: name, private: false, defaultBranch: 'main', sha },
      };
    },
    async isPublic(repository) {
      asked.push(`see ${repository}`);
      if (state.down) return { kind: 'unavailable' };
      if (state.limitedUntil !== null) {
        return { kind: 'rate-limited', resetsAt: state.limitedUntil };
      }
      const found =
        repositories.find((each) => same(each.name, repository)) ??
        repositories.find((each) => each.formerNames.some((name) => same(name, repository)));
      return found && !found.private ? { kind: 'public', id: found.id } : { kind: 'not-found' };
    },
    async readFolders(repository, sha, folders) {
      asked.push(`read ${repository} ${folders.map(({ path }) => path || '.').join(' ')}`);
      if (state.gate) await state.gate;
      if (state.down || state.unanswered.has(repository)) return { kind: 'unavailable' };
      const found = repositories.find((each) => same(each.name, repository));
      const files = found?.commits[sha];
      if (!found || found.private || !files) return { kind: 'not-found' };
      return {
        kind: 'read',
        folders: folders.map(({ path }): FolderRead => {
          const texts = Object.entries(files)
            .filter(([file]) => path === '' || file.startsWith(`${path}/`))
            .map(([file, content]) => ({
              path: path === '' ? file : file.slice(path.length + 1),
              content,
            }))
            .sort((a, b) => (a.path < b.path ? -1 : 1));
          const digest = createHash('sha256').update(JSON.stringify(texts)).digest('hex');
          return { ok: true, digest, files: { texts, binaries: [] }, leftOut: [] };
        }),
      };
    },
  };

  return {
    reader,
    state,
    asked,
    /** Every plugin the repositories' lists name, whichever list. */
    everyName: () =>
      repositories.flatMap(({ commits }) =>
        Object.values(commits).flatMap((files) => {
          const text = files['.claude-plugin/marketplace.json'];
          if (text === undefined) return [];
          const { plugins } = JSON.parse(text) as { plugins?: Array<{ name: string }> };
          return (plugins ?? []).map(({ name }) => name);
        }),
      ),
    /** What was asked since the last time this was. */
    askedSince: () => asked.splice(0, asked.length),
    repository(name: string, files: Record<string, string>, id?: number) {
      nextId = id ?? nextId + 1;
      const commitOf = (count: number) =>
        createHash('sha1').update(`${name} ${nextId} ${count}`).digest('hex');
      const main = commitOf(1);
      const made: FakeRepository = {
        id: nextId,
        name,
        formerNames: [],
        private: false,
        main,
        commits: { [main]: files },
      };
      repositories.push(made);
      const own = nextId;
      return {
        repository: made,
        /** Moves `main` to a new commit that holds `next`. */
        push(next: Record<string, string>): string {
          const count = Object.keys(made.commits).length + 1;
          const pushed = createHash('sha1').update(`${made.name} ${own} ${count}`).digest('hex');
          made.commits[pushed] = next;
          made.main = pushed;
          return pushed;
        },
        remove() {
          repositories.splice(repositories.indexOf(made), 1);
        },
      };
    },
  };
}

/** A marketplace's file, of plugins in folders of its own unless one says otherwise. */
export const marketplaceFile = (
  plugins: ReadonlyArray<{ name: string } & Record<string, unknown>>,
): Record<string, string> => ({
  '.claude-plugin/marketplace.json': JSON.stringify({
    name: 'sprocket-tools',
    owner: { name: 'Sprocket' },
    plugins: plugins.map((plugin) => ({ source: `./plugins/${plugin.name}`, ...plugin })),
  }),
});

/** A plugin's files under `folder`: a manifest, and one skill of its own name. */
export function pluginFiles(folder: string, name: string, skill = `Use ${name}.`) {
  const at = folder === '' ? '' : `${folder}/`;
  return {
    [`${at}.claude-plugin/plugin.json`]: JSON.stringify({ name }),
    [`${at}skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: ${skill}\n---\n${skill}\n`,
  };
}
