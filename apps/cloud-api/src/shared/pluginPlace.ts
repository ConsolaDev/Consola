/*
 * Where a marketplace's entry says its plugin is (CON-268), and what is said of one that cannot be
 * had, for the two parts that keep marketplaces: the public plugin catalog (`catalog`) and
 * `company`, for a workspace's private ones. Plain TypeScript, no I/O.
 */

/** GitHub's names are the same in any case. */
export const sameRepository = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();

/** An entry's source, as factory-spec reads it. */
type EntrySource =
  | { kind: 'path'; path: string }
  | {
      kind: 'github';
      repository: string;
      path?: string | undefined;
      ref?: string | undefined;
      sha?: string | undefined;
    }
  | { kind: 'unsupported'; message: string };

/**
 * Where a plugin's files are, as its marketplace's list was read: a folder, at the commit its entry
 * pins (the list's own for a folder of it), or else the one `ref` names now.
 */
export type PluginPlace =
  /** In the marketplace's own repository. */
  | { kind: 'own'; sha: string | null; ref: string | null; path: string }
  /** In another, which is only ever read as anyone could. */
  | { kind: 'elsewhere'; repository: string; sha: string | null; ref: string | null; path: string }
  /** Somewhere Consola does not read from, in words. */
  | { kind: 'unsupported'; message: string };

export function placeOf(
  list: { repository: string; commit: string; ref: string | null },
  source: EntrySource,
): PluginPlace {
  switch (source.kind) {
    case 'path':
      return { kind: 'own', sha: list.commit, ref: null, path: source.path };
    case 'github': {
      const at = { sha: source.sha ?? null, ref: source.ref ?? null, path: source.path ?? '' };
      if (!sameRepository(source.repository, list.repository)) {
        return { kind: 'elsewhere', repository: source.repository, ...at };
      }
      // The list's own ref was read at its commit: no need to ask which it names again.
      const sameRef = at.sha === null && at.ref === list.ref;
      return { kind: 'own', ...at, sha: sameRef ? list.commit : at.sha };
    }
    case 'unsupported':
      return source;
  }
}

/** What a plugin of a repository anyone cannot read is refused with. */
export const PRIVATE_ELSEWHERE =
  'This plugin is in a private repository of its own. Add that repository as a marketplace to ' +
  'install it.';

/** What an entry whose ref its repository lacks is refused with. */
export const NO_SUCH_REF =
  'Its repository has no branch, tag or commit of the name its entry gives.';

/** What an entry that pins a commit its repository lacks is refused with. */
export const NO_SUCH_COMMIT = 'Its repository has no commit of the id its entry gives.';

/** What a marketplace whose ref its repository lacks is refused with. */
export const noRefWords = (ref: string | null): string =>
  ref === null
    ? 'The repository is empty.'
    : 'The repository has no branch, tag or commit of that name.';

/** What an entry whose folder holds nothing is refused with. */
export const noFilesWords = (path: string): string =>
  path === ''
    ? 'The repository holds no file.'
    : 'The repository has no such folder at this commit.';
