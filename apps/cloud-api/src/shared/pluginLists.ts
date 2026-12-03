/*
 * The public lists of plugins Consola keeps for every workspace (CON-268), for the two parts that
 * know of them: the public plugin catalog (`catalog`), which reads them, and `company`, which shows
 * them. Each is known by its repository's id on GitHub, which a rename keeps and no other repository
 * ever has; a read under its name that finds another id is refused. Plain data.
 */

/** A list Consola keeps. `sourceId` is its source's id in every workspace, and never changes. */
export type KeptList = {
  sourceId: string;
  repositoryId: number;
  repository: string;
  title: string;
  description: string;
};

/** In the order they are shown. Each is read at its repository's default branch, and nowhere else. */
export const KEPT_LISTS: readonly KeptList[] = [
  {
    sourceId: 'consola',
    repositoryId: 1_480_281_889,
    repository: 'ConsolaDev/consola-plugins-marketplace',
    title: 'Consola',
    description: 'Consola’s own plugins, which connect agents to the tools a team works in.',
  },
  {
    sourceId: 'claude',
    repositoryId: 1_100_776_768,
    repository: 'anthropics/claude-plugins-official',
    title: 'Claude Code',
    description: 'The plugins Anthropic lists for Claude Code.',
  },
];

/** What a link to a folder of a kept list answers until that list was read: which plugin it is comes then. */
export const KEPT_LIST_UNREAD =
  'Consola is reading this list for the first time. Try again in a minute.';

/** The kept list a repository, a ref (null: the default branch) and a folder are, or null. */
export const keptListOf = (key: {
  repositoryId: number;
  ref: string | null;
  path: string;
}): KeptList | null =>
  key.ref === null && key.path === ''
    ? (KEPT_LISTS.find((each) => each.repositoryId === key.repositoryId) ?? null)
    : null;
