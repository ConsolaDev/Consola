/**
 * Code's tokens as they come: the highlighter loads on the first ask, and each block is coloured
 * a slice at a time, so a long one never holds the page up. A block that grows (an answer
 * streaming in) is carried on from its last whole line, so only the new lines are read again.
 * What was coloured is kept, so a block drawn again (a row scrolled back into view) has its
 * colours at once.
 */
import type { LineState, Tokenizer } from './highlighter.ts';
import type { CodeLine } from './kinds.ts';
import type { CodeLanguage } from './languages.ts';

/** The most of one block that is coloured; the rest is drawn plain. */
export const MAX_COLOURED_CHARS = 20_000;
/** How long one slice of a block may take before the page gets its turn. */
const SLICE_MS = 6;
/** The lines read between two looks at the clock. */
const SLICE_LINES = 10;
/** The most time one text is worth: a block that takes longer stays plain from there. */
const MOST_MS = 2000;
/** How long a language that could not be loaded is left plain before it is asked for again. */
const RETRY_AFTER_MS = 60_000;

/** A block as far as it is coloured: its whole lines, and its last, unfinished one. */
export interface ColouredCode {
  readonly language: CodeLanguage;
  /** The text `lines` hold: the block's start, up to and with a line ending. */
  readonly text: string;
  readonly lines: readonly CodeLine[];
  readonly state: LineState;
  /** The text after `text`, coloured as one line for now; null when it is not read yet. */
  readonly last: { readonly text: string; readonly lines: readonly CodeLine[] } | null;
}

const uncoloured = (language: CodeLanguage): ColouredCode => ({
  language,
  text: '',
  lines: [],
  state: undefined,
  last: null,
});

/** The part of a block that is coloured: all of it, or its first whole lines. */
export function colouredPart(code: string): string {
  if (code.length <= MAX_COLOURED_CHARS) return code;
  return code.slice(0, code.lastIndexOf('\n', MAX_COLOURED_CHARS) + 1);
}

/** Where the line ending after the `count`th line from `start` ends, at most `end`. */
function afterLines(code: string, start: number, count: number, end: number): number {
  let at = start;
  for (let line = 0; line < count && at < end; line += 1) {
    const ending = code.indexOf('\n', at);
    if (ending === -1 || ending >= end) return end;
    at = ending + 1;
  }
  return at;
}

/**
 * Carries a block's colours on towards `code`, from where `from` left off when `code` still starts
 * with it, for `SLICE_MS`. `done` once the whole block is coloured.
 */
export function advance(
  tokenizer: Tokenizer,
  language: CodeLanguage,
  from: ColouredCode | null,
  code: string,
  now: () => number = () => performance.now(),
): { readonly coloured: ColouredCode; readonly done: boolean } {
  const whole = colouredPart(code);
  const base =
    from !== null && from.language === language && whole.startsWith(from.text)
      ? from
      : uncoloured(language);
  // The last line has no line ending yet, so it may still grow.
  const end = whole.lastIndexOf('\n') + 1;
  const startedAt = now();
  let { text, state } = base;
  const lines = [...base.lines];
  let at = text.length;
  while (at < end) {
    const next = afterLines(whole, at, SLICE_LINES, end);
    // Without its own line ending, or the slice would hold one empty line more.
    const slice = whole.slice(at, next);
    const body = slice.endsWith('\r\n') ? slice.slice(0, -2) : slice.slice(0, -1);
    const read = tokenizer(body, state);
    const ending = slice.slice(body.length);
    lines.push(...withEnding(read.lines, ending));
    ({ state } = read);
    text = whole.slice(0, next);
    at = next;
    if (at < end && now() - startedAt > SLICE_MS) {
      return { coloured: { language, text, lines, state, last: null }, done: false };
    }
  }
  const rest = whole.slice(end);
  const last = rest === '' ? null : { text: rest, lines: tokenizer(rest, state).lines };
  return { coloured: { language, text, lines, state, last }, done: true };
}

/** A slice's lines with the line ending it was read without, on the last of them. */
function withEnding(lines: readonly CodeLine[], ending: string): readonly CodeLine[] {
  const last = lines.at(-1) ?? [];
  const piece = last.at(-1);
  const ended: CodeLine =
    piece === undefined
      ? [{ text: ending, kind: null }]
      : [...last.slice(0, -1), { text: piece.text + ending, kind: piece.kind }];
  return [...lines.slice(0, -1), ended];
}

// The languages, each loaded once.

const loaded = new Map<CodeLanguage, Tokenizer>();
const loading = new Map<CodeLanguage, Promise<Tokenizer | null>>();
const failedAt = new Map<CodeLanguage, number>();

/** A language's tokenizer, or null when it cannot be loaded: its code is then drawn plain. */
function tokenizerOf(language: CodeLanguage): Promise<Tokenizer | null> {
  const ready = loaded.get(language);
  if (ready !== undefined) return Promise.resolve(ready);
  const underway = loading.get(language);
  if (underway !== undefined) return underway;
  const failed = failedAt.get(language);
  if (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS) return Promise.resolve(null);
  const asked = import('./highlighter.ts')
    .then((highlighter) => highlighter.loadTokenizer(language))
    .then(
      (tokenizer) => {
        loaded.set(language, tokenizer);
        return tokenizer;
      },
      () => {
        failedAt.set(language, Date.now());
        return null;
      },
    )
    .finally(() => loading.delete(language));
  loading.set(language, asked);
  return asked;
}

// What was coloured, the block used least recently let go first.

const MAX_KEPT_BLOCKS = 300;
const MAX_KEPT_CHARS = 2_000_000;
const kept = new Map<string, ColouredCode>();
let keptChars = 0;

const keyOf = (language: CodeLanguage, code: string) => `${language}\n${code}`;

/** A block coloured before, or undefined. */
export function keptColours(language: CodeLanguage, code: string): ColouredCode | undefined {
  return kept.get(keyOf(language, code));
}

/** Keeps a block's colours, in place of those of the shorter block it grew from. */
export function keepColours(code: string, coloured: ColouredCode, grewFrom?: string): void {
  if (grewFrom !== undefined && grewFrom !== code) forget(keyOf(coloured.language, grewFrom));
  const key = keyOf(coloured.language, code);
  forget(key);
  if (code.length > MAX_KEPT_CHARS / 10) return;
  kept.set(key, coloured);
  keptChars += key.length;
  for (const oldest of kept.keys()) {
    if (kept.size <= MAX_KEPT_BLOCKS && keptChars <= MAX_KEPT_CHARS) break;
    forget(oldest);
  }
}

function forget(key: string): void {
  if (kept.delete(key)) keptChars -= key.length;
}

/**
 * Colours `code` from where `from` left off, telling `onColoured` after each slice, until it is
 * done or stopped. Answers the way to stop. A block that carries on with its language loaded gets
 * its first slice before this returns, so a streaming block's new text is never drawn plain first.
 */
export function colour(
  language: CodeLanguage,
  code: string,
  from: ColouredCode | null,
  onColoured: (coloured: ColouredCode, done: boolean) => void,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let spent = 0;
  const step = (tokenizer: Tokenizer, at: ColouredCode | null) => {
    if (stopped) return;
    const startedAt = performance.now();
    try {
      const { coloured, done } = advance(tokenizer, language, at, code);
      spent += performance.now() - startedAt;
      onColoured(coloured, done);
      if (!done && spent < MOST_MS) timer = setTimeout(() => step(tokenizer, coloured), 0);
    } catch {
      // A grammar that fails on this text leaves it as it is drawn: what is coloured, then plain.
    }
  };
  const ready = loaded.get(language);
  if (ready !== undefined && from !== null) {
    step(ready, from);
  } else {
    void tokenizerOf(language).then((tokenizer) => {
      if (tokenizer === null || stopped) return;
      timer = setTimeout(() => step(tokenizer, from), 0);
    });
  }
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
