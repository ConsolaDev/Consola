/**
 * How many lines an edit of Claude's added and removed, read from what its tool answered, and only
 * where that says for sure. Nothing is answered for an edit that cannot be counted: one whose old
 * text is not there, one held for review, or one whose two texts alone do not settle the count.
 *
 * The work is bounded. A patch or a new file is walked once, and two texts are compared only while
 * they are small and alike.
 */
import { diffArrays } from 'diff';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

export interface LineCounts {
  readonly additions: number;
  readonly deletions: number;
}

/** Texts longer than this, together, are not compared. */
const MAX_COMPARED_CHARS = 100_000;
/** Texts that differ in more lines than this are not compared to the end. */
const MAX_COMPARED_EDITS = 400;

/** What Edit, MultiEdit and Write answer (`FileEditOutput` and `FileWriteOutput` of the SDK). */
export const decodeClaudeFileEditResult = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.optional(Schema.String),
    filePath: Schema.String,
    content: Schema.optional(Schema.String),
    structuredPatch: Schema.mutable(
      Schema.Array(
        Schema.Struct({
          oldStart: Schema.Number,
          oldLines: Schema.Number,
          newStart: Schema.Number,
          newLines: Schema.Number,
          lines: Schema.mutable(Schema.Array(Schema.String)),
        }),
      ),
    ),
    userModified: Schema.optional(Schema.Boolean),
    // Held for the machine's owner to review: the file is unchanged.
    staged: Schema.optional(Schema.Boolean),
  }),
);

/** What NotebookEdit answers (`NotebookEditOutput`): a cell's source, before and after. */
const decodeNotebookEditResult = Schema.decodeUnknownOption(
  Schema.Struct({
    edit_mode: Schema.String,
    new_source: Schema.String,
    old_source: Schema.optional(Schema.String),
    error: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

const decodeEditInput = Schema.decodeUnknownOption(
  Schema.Struct({
    old_string: Schema.String,
    new_string: Schema.String,
    replace_all: Schema.optional(Schema.Boolean),
  }),
);

/** The lines of a whole text: none for an empty one, and no last empty line after a newline. */
function lineCount(text: string): number {
  if (text === '') return 0;
  let lines = text.endsWith('\n') ? 0 : 1;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines += 1;
  return lines;
}

interface ComparedLine {
  readonly text: string;
  /** The first or the last line of an edit's text: the file's line may hold more than it. */
  readonly first: boolean;
  readonly last: boolean;
}

const comparedLines = (text: string): ComparedLine[] => {
  const lines = text.split('\n');
  return lines.map((line, index) => ({
    text: line,
    first: index === 0,
    last: index === lines.length - 1,
  }));
};

const isEdge = (line: ComparedLine) => line.first || line.last;
const samePlace = (a: ComparedLine, b: ComparedLine) => a.first === b.first && a.last === b.last;

/** Whether two lines are the same in the file for sure. */
const surelySame = (a: ComparedLine, b: ComparedLine) => a.text === b.text && samePlace(a, b);

/** Whether two lines may be the same in the file, whatever stands around the edit. */
function maybeSame(a: ComparedLine, b: ComparedLine): boolean {
  if (samePlace(a, b)) return a.text === b.text;
  if (isEdge(a) && isEdge(b)) return true;
  return isEdge(a) ? b.text.includes(a.text) : a.text.includes(b.text);
}

function compare(
  before: ComparedLine[],
  after: ComparedLine[],
  comparator: (a: ComparedLine, b: ComparedLine) => boolean,
): LineCounts | undefined {
  const changes = diffArrays(before, after, { comparator, maxEditLength: MAX_COMPARED_EDITS });
  // It gave up: the texts differ in more lines than are compared.
  if (changes === undefined) return undefined;
  let additions = 0;
  let deletions = 0;
  for (const change of changes) {
    if (change.added) additions += change.value.length;
    else if (change.removed) deletions += change.value.length;
  }
  return { additions, deletions };
}

/** The lines that differ between two whole texts. */
function wholeTextCounts(before: string, after: string): LineCounts | undefined {
  if (before === '' || after === '') {
    return { additions: lineCount(after), deletions: lineCount(before) };
  }
  if (before.length + after.length > MAX_COMPARED_CHARS) return undefined;
  const lines = (text: string) => comparedLines(text.endsWith('\n') ? text.slice(0, -1) : text);
  return compare(lines(before), lines(after), (a, b) => a.text === b.text);
}

/**
 * The lines an edit of one place changed, from the text it replaced and the text it put there. The
 * two may start and end inside a line, so the file's own lines are not known. Counted only when
 * what stands around them cannot change the count.
 */
function replacementCounts(before: string, after: string): LineCounts | undefined {
  if (before === '' || before === after) return undefined;
  if (before.length + after.length > MAX_COMPARED_CHARS) return undefined;
  const [from, to] = [comparedLines(before), comparedLines(after)];
  const least = compare(from, to, maybeSame);
  const most = compare(from, to, surelySame);
  return least !== undefined && most !== undefined && least.additions === most.additions
    ? most
    : undefined;
}

/**
 * The lines a finished edit added and removed, or undefined when they cannot be counted. `tool` is
 * the tool's name in lower case, `input` what Claude called it with, and `result` the structured
 * result it answered, if any.
 */
export function claudeEditLineCounts(edit: {
  readonly tool: string;
  readonly input: unknown;
  readonly result: unknown;
}): LineCounts | undefined {
  if (edit.tool === 'notebookedit') {
    const result = Option.getOrUndefined(decodeNotebookEditResult(edit.result));
    if (result === undefined || (result.error ?? '') !== '') return undefined;
    const { edit_mode: mode, new_source: after, old_source: before } = result;
    if (mode === 'insert') return wholeTextCounts('', after);
    if (before === undefined) return undefined;
    if (mode === 'delete') return wholeTextCounts(before, '');
    return mode === 'replace' ? wholeTextCounts(before, after) : undefined;
  }
  const result = Option.getOrUndefined(decodeClaudeFileEditResult(edit.result));
  if (result?.staged === true) return undefined;
  if (result !== undefined && result.structuredPatch.length > 0) {
    let additions = 0;
    let deletions = 0;
    for (const { lines } of result.structuredPatch) {
      for (const line of lines) {
        if (line.startsWith('+')) additions += 1;
        else if (line.startsWith('-')) deletions += 1;
      }
    }
    return { additions, deletions };
  }
  // A new file comes with no patch, only its content. A file written over with no patch was not
  // compared (too large, or it took too long), and an empty file adds nothing to count.
  if (edit.tool === 'write') {
    return result?.type === 'create' && result.content
      ? { additions: lineCount(result.content), deletions: 0 }
      : undefined;
  }
  if (edit.tool !== 'edit' || result?.userModified === true) return undefined;
  const input = Option.getOrUndefined(decodeEditInput(edit.input));
  return input === undefined || input.replace_all === true
    ? undefined
    : replacementCounts(input.old_string, input.new_string);
}
