/**
 * How a factory's Markdown files (an agent, an automation, a skill's `SKILL.md`) are shown in the
 * definition's editor, and the few rules of editing them drawn as they read: a list goes on when
 * Enter is pressed at the end of an item, ends on an empty one, and a task's box ticks. Plain
 * text rules, so the editor's commands stay small and these are tested without one.
 */

/** Drawn as it reads, edited in place (`rendered`), or the Markdown as written (`source`). */
export type MarkdownView = 'rendered' | 'source';

/**
 * The two views, in the order the switch shows them, with what each does to a file the person
 * edits (`hint`) and to one they only read (`readHint`).
 */
export const MARKDOWN_VIEWS: ReadonlyArray<{
  readonly view: MarkdownView;
  readonly label: string;
  readonly hint: string;
  readonly readHint: string;
}> = [
  {
    view: 'rendered',
    label: 'Rendered',
    hint: 'Edit the file as it reads',
    readHint: 'Show the file as it reads',
  },
  {
    view: 'source',
    label: 'Source',
    hint: 'Edit the Markdown as written',
    readHint: 'Show the Markdown as written',
  },
];

/** Whether a file is Markdown, by its name, and so has the two views. */
export const isMarkdownPath = (path: string): boolean => /\.md$/i.test(path);

/** The view the switch turns to. */
export const otherView = (view: MarkdownView): MarkdownView =>
  view === 'rendered' ? 'source' : 'rendered';

/** What a screen reader hears once the view changed. */
export const markdownViewSaid = (view: MarkdownView): string =>
  view === 'rendered' ? 'Markdown shown rendered' : 'Markdown shown as source';

/** A list item's line, read by its columns. */
export interface ListLine {
  /** The spaces before the marker. */
  readonly indent: string;
  /** Where the marker starts: the indent's length. */
  readonly markerStart: number;
  /** Where the item's own text starts: after the marker, its spaces and a task's box. */
  readonly contentStart: number;
  /** A task's box, `[ ]` or `[x]`, where it is on the line. */
  readonly box: { readonly from: number; readonly to: number; readonly checked: boolean } | null;
  /** What the next item starts with, after the indent: its marker, a space, and an empty box for a task. */
  readonly next: string;
  /** Whether the item holds no text yet. */
  readonly empty: boolean;
}

/**
 * A marker (`-`, `*`, `+`, or a number with `.` or `)`), the spaces after it, and a task's box.
 * The marker must be followed by a space or end the line: `**bold**` and `---` are no items.
 */
const LIST_LINE = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))(?:([ \t]+)(\[[ xX]\](?:[ \t]+|$))?|$)/;

/** A list item's line, or null for any other line. */
export function listLineOf(text: string): ListLine | null {
  const match = LIST_LINE.exec(text);
  if (!match) return null;
  const [whole, indent = '', bullet, number, delimiter, spacing, box] = match;
  const markerStart = indent.length;
  const marker = bullet ?? `${Number(number) + 1}${delimiter}`;
  const boxFrom = box === undefined ? -1 : whole.length - box.length;
  return {
    indent,
    markerStart,
    contentStart: whole.length,
    box:
      boxFrom < 0 ? null : { from: boxFrom, to: boxFrom + 3, checked: /x/i.test(box?.[1] ?? '') },
    next: `${marker}${spacing && !spacing.includes('\t') ? spacing : ' '}${box === undefined ? '' : '[ ] '}`,
    empty: text.slice(whole.length).trim() === '',
  };
}

/**
 * What Enter does at `column` on a list item's line: starts the next item, carrying what follows
 * the caret into it (`continue`), or, on an item with no text, ends the list (`end`: the line
 * empties). Null on any other line, and with the caret inside the marker, where Enter stays
 * Enter.
 */
export function listContinuation(
  text: string,
  column: number,
): { readonly kind: 'continue'; readonly insert: string } | { readonly kind: 'end' } | null {
  const line = listLineOf(text);
  if (!line || column < line.contentStart) return null;
  if (line.empty) return { kind: 'end' };
  return { kind: 'continue', insert: `\n${line.indent}${line.next}` };
}

/**
 * What Backspace takes at the very start of a list item's text: its marker, spaces and box, as
 * the one thing the rendered view draws them as. Null anywhere else.
 */
export function listMarkerAt(
  text: string,
  column: number,
): { readonly from: number; readonly to: number } | null {
  const line = listLineOf(text);
  if (!line || column !== line.contentStart || column === line.markerStart) return null;
  return { from: line.markerStart, to: line.contentStart };
}

/** A task's box ticked or cleared: `[ ]` and `[x]` swap; anything else is no box. */
export function toggledTaskBox(box: string): string | null {
  if (box === '[ ]') return '[x]';
  if (box === '[x]' || box === '[X]') return '[ ]';
  return null;
}

/**
 * Whether a stretch is only Markdown's own marks and plain space (`#`, `**`, a fence, a quote's `>`,
 * a list's bullet or number, a task's box), which say nothing. A view no one can put a caret in hides
 * nothing else, so no word, address or character someone else wrote is out of sight there.
 */
export function isMarksOnly(text: string): boolean {
  return (
    /^[\t #*+\-<=>\\_`~]*$/.test(text) ||
    /^[\t ]*\d{1,9}[.)][\t ]*$/.test(text) ||
    /^\[[\t xX]\]$/.test(text)
  );
}

/**
 * Where a link may lead from the rendered view: only an address written out in full, on
 * `https:` or `http:`. Anything else (a relative path, `javascript:`, a fragment) leads nowhere.
 */
export function linkTarget(url: string): string | null {
  const address = url.trim();
  return /^https?:\/\/[^\s<>"'`]+$/i.test(address) ? address : null;
}
