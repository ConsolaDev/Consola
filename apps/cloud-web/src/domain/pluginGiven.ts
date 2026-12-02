import { pluginServerState } from './pluginServers';
import type { PreviewedPlugin } from './plugins';

/**
 * The files agents would get of a plugin, as a preview lays them out (CON-268): by the skill they
 * belong to, then the ones every skill shares; and how much of a long text is drawn at first.
 * Which files agents get is the API's to say. Nothing here leaves one out.
 */

/** A file agents get, as far as laying it out needs. */
type Placed = { path: string; characters: number };

/** A skill agents are offered, by the path of its `SKILL.md`, with its folder's files. */
type Offered<File extends Placed> = { name: string; path: string; files: readonly File[] };

/** What agents get, as the API groups it: each skill's files, and the ones every skill may read. */
type Given<File extends Placed, Skill extends Offered<File>> = {
  skills: readonly Skill[];
  shared: readonly File[];
};

/** Files listed together: a skill's, or the shared ones (`skill` null). */
export type GivenGroup<File extends Placed, Skill extends Offered<File>> = {
  skill: Skill | null;
  files: File[];
  characters: number;
};

/** Every file agents get, each once. */
export function givenFiles<File extends Placed>(given: Given<File, Offered<File>>): File[] {
  return [...given.skills.flatMap((skill) => skill.files), ...given.shared];
}

/** What agents may use of a plugin, as a preview or an installed one's page holds it. */
type Servers = Pick<PreviewedPlugin, 'mcpServers'>;

/** The MCP servers a plugin names that can be connected: those an agent may use one day. */
export function connectableServers({ mcpServers }: Servers): PreviewedPlugin['mcpServers'] {
  return mcpServers.filter((server) => pluginServerState(server, []).kind === 'connectable');
}

/** What agents get of plugins together: files to follow, or only the tools of servers, or nothing. */
export type AgentsGet =
  | { kind: 'files' }
  | { kind: 'servers'; count: number }
  | { kind: 'nothing' };

export function agentsGet(
  plugins: ReadonlyArray<Pick<PreviewedPlugin, 'carried' | 'mcpServers'>>,
): AgentsGet {
  const files = plugins.some(
    ({ carried }) => carried.refused === null && givenFiles(carried).length > 0,
  );
  if (files) return { kind: 'files' };
  const count = plugins.reduce((total, plugin) => total + connectableServers(plugin).length, 0);
  return count > 0 ? { kind: 'servers', count } : { kind: 'nothing' };
}

/** How much text files hold together. */
export function charactersOf(files: readonly Placed[]): number {
  return files.reduce((total, file) => total + file.characters, 0);
}

function byPath(a: Placed, b: Placed): number {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

/** The skills in the API's order, each with its `SKILL.md` first, then the shared files, if any. */
export function givenGroups<File extends Placed, Skill extends Offered<File>>(
  given: Given<File, Skill>,
): Array<GivenGroup<File, Skill>> {
  const groups: Array<GivenGroup<File, Skill>> = given.skills.map((skill) => ({
    skill,
    files: [
      ...skill.files.filter((file) => file.path === skill.path),
      ...skill.files.filter((file) => file.path !== skill.path).sort(byPath),
    ],
    characters: charactersOf(skill.files),
  }));
  if (given.shared.length > 0) {
    groups.push({
      skill: null,
      files: [...given.shared].sort(byPath),
      characters: charactersOf(given.shared),
    });
  }
  return groups;
}

/** What an update does to the files agents get, with the text before and after of each. */
export type FileChanges<File extends Placed> = {
  changed: Array<{ path: string; before: File; after: File }>;
  added: File[];
  removed: File[];
};

/**
 * An update's files, from the lists the API gives and the files agents would get. Null when a list
 * names a file that is not among those: then the answer is not one to approve by.
 */
export function fileChanges<File extends Placed>(
  files: {
    added: readonly string[];
    removed: readonly File[];
    changed: ReadonlyArray<{ path: string; was: File }>;
  },
  given: Given<File, Offered<File>>,
): FileChanges<File> | null {
  const now = new Map(givenFiles(given).map((file) => [file.path, file]));
  const added: File[] = [];
  for (const path of files.added) {
    const file = now.get(path);
    if (file === undefined) return null;
    added.push(file);
  }
  const changed: FileChanges<File>['changed'] = [];
  for (const { path, was } of files.changed) {
    const after = now.get(path);
    if (after === undefined) return null;
    changed.push({ path, before: was, after });
  }
  return { changed, added, removed: [...files.removed] };
}

/** A preview with more files than this starts with its groups folded. */
export const FILES_LISTED_OPEN = 24;

/** The most files whose texts an update opens by itself, and the most text in them. */
export const CHANGES_OPEN = { files: 4, characters: 24_000 };

/** How many of an update's files, from the first, start open: each one whole, never a part. */
export function openAtFirst(characters: readonly number[]): number {
  let total = 0;
  let open = 0;
  for (const each of characters) {
    total += each;
    if (open === CHANGES_OPEN.files || (open > 0 && total > CHANGES_OPEN.characters)) break;
    open += 1;
  }
  return open;
}

/** How much of a text is drawn before the person asks for all of it. */
export const TEXT_SHOWN_MAX = 20_000;

/**
 * The start of a text, as much as is drawn at first, or all of one that is short: cut at a line's
 * end when one is near, and never through a character. What stands before `atLeast` is never cut,
 * so a change further down is never out of reach.
 */
export function shownAtFirst(text: string, atLeast = 0): string {
  const max = Math.max(TEXT_SHOWN_MAX, atLeast);
  // A little over the limit is not worth a button.
  if (text.length <= max + TEXT_SHOWN_MAX / 10) return text;
  const lineEnd = text.indexOf('\n', max);
  if (lineEnd !== -1 && lineEnd - max <= TEXT_SHOWN_MAX / 10) return text.slice(0, lineEnd);
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd8_00 && code <= 0xdb_ff ? max - 1 : max);
}

// What changed between two texts.

/** Lines of a text, the first numbered 1, both ends included. None when `to` is before `from`. */
export type LineSpan = { from: number; to: number };

/**
 * A text's lines, each with the break that ends it, broken where the reader breaks them (a lone
 * carriage return too), so a span's numbers are the reader's.
 */
function linesOf(text: string): string[] {
  const lines = text.split(/(?<=\n|\r(?!\n))/);
  if (/[\r\n]$/.test(text)) lines.push('');
  return lines;
}

/** Whether two lines are the same: a text's last line has no break, whatever follows it elsewhere. */
function sameLine(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a === b) return true;
  const broken = /[\r\n]$/;
  if (broken.test(a) && broken.test(b)) return false;
  return a.replace(/[\r\n]+$/, '') === b.replace(/[\r\n]+$/, '');
}

/** Whether two texts differ only in how their lines end, which the reader does not draw. */
export function onlyLineEndsDiffer(before: string, after: string): boolean {
  const plain = (text: string) => text.replaceAll(/\r\n?/g, '\n');
  return before !== after && plain(before) === plain(after);
}

/**
 * Where two texts differ: every line before and after the spans is the same in both. It is one span
 * of each, from the first line that differs to the last, so it may hold lines that are the same and
 * never leaves out one that is not. An added or a removed run of lines is an empty span of the other.
 */
export function changedLines(before: string, after: string): { before: LineSpan; after: LineSpan } {
  const was = linesOf(before);
  const is = linesOf(after);
  const shorter = Math.min(was.length, is.length);
  let start = 0;
  while (start < shorter && sameLine(was[start], is[start])) {
    start += 1;
  }
  let end = 0;
  while (end < shorter - start && sameLine(was[was.length - 1 - end], is[is.length - 1 - end])) {
    end += 1;
  }
  return {
    before: { from: start + 1, to: was.length - end },
    after: { from: start + 1, to: is.length - end },
  };
}

/** Where in a text a span ends, so as much as that is drawn. */
export function spanEnd(text: string, span: LineSpan): number {
  return linesOf(text)
    .slice(0, span.to)
    .reduce((at, line) => at + line.length, 0);
}
