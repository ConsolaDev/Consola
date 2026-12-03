/** An edit's change as lines to draw, read from what its harness reported. Pure. */

export type DiffLineKind = 'add' | 'remove' | 'context' | 'hunk' | 'plain';

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
}

/** The most lines drawn of one change. */
export const MAX_DIFF_LINES = 4000;
/** The most characters drawn of one change, and of one line of it. */
export const MAX_DIFF_CHARS = 200_000;
export const MAX_LINE_CHARS = 2000;
/** Unchanged lines kept on either side of a replacement. */
const CONTEXT = 3;

const FILE_HEADER =
  /^(?:diff --git |index [0-9a-f]|--- |\+\+\+ |new file mode |deleted file mode |similarity index |rename (?:from|to) )/u;

/** A unified diff, or any other text, which is drawn as it is. */
export function diffLines(text: string): readonly DiffLine[] {
  const lines = text.replace(/\n$/u, '').split('\n');
  const reads = lines.some((line) => line.startsWith('@@'));
  if (!reads && !lines.some((line) => /^[+-]/u.test(line))) {
    return lines.map((line) => ({ kind: 'plain', text: line }));
  }
  const drawn: DiffLine[] = [];
  let inHunk = !reads;
  for (const line of lines) {
    if (line.startsWith('@@')) {
      inHunk = true;
      drawn.push({ kind: 'hunk', text: line });
    } else if (line.startsWith('diff --git ')) {
      // The next file of several.
      inHunk = false;
      drawn.push({ kind: 'hunk', text: line.slice('diff --git '.length) });
    } else if (!inHunk && FILE_HEADER.test(line)) {
      // The path is said above the change.
    } else if (line.startsWith('+')) drawn.push({ kind: 'add', text: line.slice(1) });
    else if (line.startsWith('-')) drawn.push({ kind: 'remove', text: line.slice(1) });
    else if (line.startsWith('\\')) drawn.push({ kind: 'hunk', text: line });
    else drawn.push({ kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line });
  }
  return drawn;
}

/** A text replaced by another: what they share at both ends is context. */
export function replacementLines(before: string, after: string): readonly DiffLine[] {
  const old = before === '' ? [] : before.split('\n');
  const next = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start += 1;
  let end = 0;
  while (
    end < old.length - start &&
    end < next.length - start &&
    old[old.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end += 1;
  }
  const context = (lines: readonly string[]) =>
    lines.map((text): DiffLine => ({ kind: 'context', text }));
  return [
    ...context(old.slice(Math.max(0, start - CONTEXT), start)),
    ...old.slice(start, old.length - end).map((text): DiffLine => ({ kind: 'remove', text })),
    ...next.slice(start, next.length - end).map((text): DiffLine => ({ kind: 'add', text })),
    ...context(old.slice(old.length - end, Math.min(old.length, old.length - end + CONTEXT))),
  ];
}

/** A change as far as it is drawn, with what is left out of it. */
export interface CutDiff {
  readonly lines: readonly DiffLine[];
  /** How many lines are not drawn. */
  readonly missing: number;
  /** How many of those drawn are cut short. */
  readonly shortened: number;
}

/** As much of a change as a page can draw: a generated file can be one line of megabytes. */
export function cutDiff(all: readonly DiffLine[]): CutDiff {
  const lines: DiffLine[] = [];
  let room = MAX_DIFF_CHARS;
  let shortened = 0;
  for (const line of all.slice(0, MAX_DIFF_LINES)) {
    const long = line.text.length > MAX_LINE_CHARS;
    const text = long
      ? // A character outside the basic plane is two units: never half of one.
        line.text.slice(0, MAX_LINE_CHARS).replace(/[\ud800-\udbff]$/u, '')
      : line.text;
    if (text.length > room) break;
    room -= text.length;
    if (long) shortened += 1;
    lines.push(long ? { kind: line.kind, text } : line);
  }
  return { lines, missing: all.length - lines.length, shortened };
}
