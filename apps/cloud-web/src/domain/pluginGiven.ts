/**
 * The files agents would get of a plugin, as a preview lays them out (CON-268): by the skill they
 * belong to, then the ones every skill shares; and how much of a long text is drawn at first.
 * Which files agents get is the API's to say. Nothing here leaves one out.
 */

/** A file agents get, as far as laying it out needs. */
type Placed = { path: string; characters: number };

/** A skill agents are offered, by the path of its `SKILL.md`. */
type Offered = { name: string; path: string };

/** Files that belong together: a skill's, or the shared ones (`skill` null). */
export type GivenGroup<Skill extends Offered, File extends Placed> = {
  skill: Skill | null;
  files: File[];
  characters: number;
};

const SKILL_FILE = 'SKILL.md';

/** The folder a skill's `SKILL.md` is in: `''` for one at the plugin's root. */
export function skillFolder(skillFile: string): string {
  const end = skillFile.lastIndexOf('/');
  return end === -1 ? '' : skillFile.slice(0, end);
}

function isIn(path: string, folder: string): boolean {
  return folder === '' || path.startsWith(`${folder}/`);
}

/** The order a skill's files are listed in: its `SKILL.md` first, then by path. */
function skillFileFirst(skillFile: string) {
  return (a: Placed, b: Placed): number => {
    if (a.path === skillFile || b.path === skillFile) return a.path === skillFile ? -1 : 1;
    return byPath(a, b);
  };
}

function byPath(a: Placed, b: Placed): number {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

/**
 * Every file, each in one group: the skill whose folder holds it most closely, in the order the
 * skills came, then the files in no skill's folder. Two skills of one `SKILL.md` keep one group, the
 * first's, so no file is listed twice.
 */
export function groupGiven<Skill extends Offered, File extends Placed>(
  skills: readonly Skill[],
  files: readonly File[],
): Array<GivenGroup<Skill, File>> {
  const bySkill = new Map<string, { skill: Skill; files: File[] }>();
  for (const skill of skills) {
    const folder = skillFolder(skill.path);
    if (!bySkill.has(folder)) bySkill.set(folder, { skill, files: [] });
  }
  const shared: File[] = [];
  for (const file of files) {
    let closest: string | null = null;
    for (const folder of bySkill.keys()) {
      if (!isIn(file.path, folder)) continue;
      if (closest === null || folder.length > closest.length) closest = folder;
    }
    const held = closest === null ? undefined : bySkill.get(closest);
    (held?.files ?? shared).push(file);
  }
  const groups: Array<GivenGroup<Skill, File>> = [...bySkill.values()]
    .filter((group) => group.files.length > 0)
    .map(({ skill, files: its }) => ({
      skill,
      files: its.sort(skillFileFirst(skill.path)),
      characters: charactersOf(its),
    }));
  if (shared.length > 0) {
    groups.push({ skill: null, files: shared.sort(byPath), characters: charactersOf(shared) });
  }
  return groups;
}

/** How much text files hold together. */
export function charactersOf(files: readonly Placed[]): number {
  return files.reduce((total, file) => total + file.characters, 0);
}

/** A file's path as its group says it: under a skill's folder, from there. */
export function pathInGroup(path: string, skill: Offered | null): string {
  const folder = skill === null ? '' : skillFolder(skill.path);
  return folder !== '' && isIn(path, folder) ? path.slice(folder.length + 1) : path;
}

/** Whether a file is the one a skill is written in. */
export function isSkillFile(path: string): boolean {
  return path === SKILL_FILE || path.endsWith(`/${SKILL_FILE}`);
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
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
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
  while (start < shorter && sameLine(was[start], is[start])) start += 1;
  let end = 0;
  while (end < shorter - start && sameLine(was[was.length - 1 - end], is[is.length - 1 - end]))
    end += 1;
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
