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
/** A longer line is drawn plain. */
export const MAX_LINE_CHARS = 400;
/** So is a line that repeats one character this often, which no grammar's regexes expect. */
const MAX_RUN = 100;
/** How long one slice of a block may take before the page gets its turn. */
const SLICE_MS = 6;
/** The most time one block is worth, over all its slices and however often it grows. */
export const MOST_MS = 5000;
/** A line that took longer is left plain, and the block with it from there. */
export const SLOW_LINE_MS = 250;
/**
 * A language's first lines are given more: they are slow on any machine, and slower on a busy one,
 * since a grammar's regexes are made when they are first used.
 */
export const FIRST_LINES = 20;
const SLOW_FIRST_LINE_MS = 1000;
/** How many blocks may be given up on before their language is left plain. */
const MAX_GIVEN_UP = 3;
/** How long a language that could not be loaded is left plain before it is asked for again. */
const RETRY_AFTER_MS = 60_000;

/**
 * A block as far as it is coloured: its whole lines, and its last, unfinished one.
 *
 * What holds the page is one line at most, since the clock is read after each. Nothing can stop a
 * regex half way, so what bounds that line is its length (`MAX_LINE_CHARS`, `MAX_RUN`) and the
 * grammars' regexes, none of which takes exponential time (`highlighter.ts`, `safeRegex`): the
 * slowest lines fuzzing found take about 100 ms, and one over `SLOW_LINE_MS` ends its block.
 */
export interface ColouredCode {
  readonly language: CodeLanguage;
  /** The text `lines` hold: the block's start, up to and with a line ending. */
  readonly text: string;
  readonly lines: readonly CodeLine[];
  readonly state: LineState;
  /** The text after `text`, coloured as one line for now; null when it is not read yet. */
  readonly last: { readonly text: string; readonly lines: readonly CodeLine[] } | null;
  /** The time spent on the block so far, kept as it grows and is drawn again. */
  readonly spentMs: number;
  /** Whether there is more to colour, or no more will be: it is all coloured, or took too long. */
  readonly stage: 'partial' | 'done' | 'gave-up';
}

const uncoloured = (language: CodeLanguage, spentMs: number): ColouredCode => ({
  language,
  text: '',
  lines: [],
  state: undefined,
  last: null,
  spentMs,
  stage: 'partial',
});

/** The part of a block that is coloured: all of it, or its first whole lines. */
export function colouredPart(code: string): string {
  if (code.length <= MAX_COLOURED_CHARS) return code;
  return code.slice(0, code.lastIndexOf('\n', MAX_COLOURED_CHARS) + 1);
}

/** A line no grammar is asked to read: a very long one, or one that repeats a character at length. */
export function leftPlain(line: string): boolean {
  if (line.length > MAX_LINE_CHARS) return true;
  let run = 1;
  for (let at = 1; at < line.length; at += 1) {
    run = line[at] === line[at - 1] ? run + 1 : 1;
    if (run > MAX_RUN && line[at] !== ' ') return true;
  }
  return false;
}

/** How many lines each language's tokenizer has read. */
const linesRead = new WeakMap<Tokenizer, { count: number }>();

const plainLine = (text: string): CodeLine => [{ text, kind: null }];

/**
 * Carries a block's colours on towards `code`, from where `from` left off when `code` still starts
 * with it, for `SLICE_MS`. The block is given up on, and left plain from there, once it has taken
 * `MOST_MS` in all or a line took `SLOW_LINE_MS`.
 */
export function advance(
  tokenizer: Tokenizer,
  language: CodeLanguage,
  from: ColouredCode | null,
  code: string,
  now: () => number = () => performance.now(),
): ColouredCode {
  const whole = colouredPart(code);
  const same = from !== null && from.language === language;
  const base =
    same && whole.startsWith(from.text) ? from : uncoloured(language, same ? from.spentMs : 0);
  if (base.stage === 'gave-up') return base;
  // The last line has no line ending yet, so it may still grow.
  const end = whole.lastIndexOf('\n') + 1;
  const startedAt = now();
  let at = startedAt;
  const lines = [...base.lines];
  let { text, state, spentMs } = base;
  const until = (
    stage: ColouredCode['stage'],
    last: ColouredCode['last'] = null,
  ): ColouredCode => ({
    language,
    text,
    lines,
    state,
    last,
    spentMs,
    stage,
  });

  const seen = linesRead.get(tokenizer) ?? { count: 0 };
  linesRead.set(tokenizer, seen);

  /** One line's colours, or null when it took too long. */
  const read = (line: string, ending: string): CodeLine | null => {
    if (line === '' || leftPlain(line)) return plainLine(line + ending);
    const slow = seen.count < FIRST_LINES ? SLOW_FIRST_LINE_MS : SLOW_LINE_MS;
    seen.count += 1;
    const answer = tokenizer(line, state, Math.min(slow, MOST_MS - spentMs));
    const took = now() - at;
    at += took;
    spentMs += took;
    if (took > slow || spentMs >= MOST_MS) return null;
    if (ending !== '') ({ state } = answer);
    return withEnding(answer.lines[0] ?? plainLine(line), ending);
  };

  while (text.length < end) {
    const next = whole.indexOf('\n', text.length) + 1;
    const ending = whole[next - 2] === '\r' && next - 2 >= text.length ? '\r\n' : '\n';
    const line = read(whole.slice(text.length, next - ending.length), ending);
    if (line === null) return until('gave-up');
    lines.push(line);
    text = whole.slice(0, next);
    if (text.length < end && at - startedAt > SLICE_MS) return until('partial');
  }
  const rest = whole.slice(end);
  if (rest === '') return until('done');
  const last = read(rest, '');
  return last === null ? until('gave-up') : until('done', { text: rest, lines: [last] });
}

/** A line with its ending, joined to its last piece. */
function withEnding(line: CodeLine, ending: string): CodeLine {
  const last = line.at(-1);
  if (ending === '') return line;
  if (last === undefined) return plainLine(ending);
  return [...line.slice(0, -1), { text: last.text + ending, kind: last.kind }];
}

// The languages, each loaded once.

const loaded = new Map<CodeLanguage, Tokenizer>();
const loading = new Map<CodeLanguage, Promise<Tokenizer | null>>();
const failedAt = new Map<CodeLanguage, number>();
const givenUp = new Map<CodeLanguage, number>();

/** Whether a language is left plain, after several blocks in it took too long. */
const isGivenUp = (language: CodeLanguage) => (givenUp.get(language) ?? 0) >= MAX_GIVEN_UP;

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

// What was coloured, and what was given up on, the block kept longest ago let go first.

const MAX_KEPT_BLOCKS = 300;
const MAX_KEPT_CHARS = 2_000_000;
const kept = new Map<string, ColouredCode>();
let keptChars = 0;

const keyOf = (language: CodeLanguage, code: string) => `${language}\n${code}`;

/** A block's colours as they were last known, or undefined. */
export function keptColours(language: CodeLanguage, code: string): ColouredCode | undefined {
  return kept.get(keyOf(language, code));
}

/** The longest block kept that `code` starts with, to carry on from: one it grew from. */
export function keptStart(language: CodeLanguage, code: string): ColouredCode | null {
  let longest: ColouredCode | null = null;
  let length = -1;
  const whole = keyOf(language, code);
  for (const [key, coloured] of kept) {
    if (key.length <= length || !whole.startsWith(key)) continue;
    longest = coloured;
    ({ length } = key);
  }
  return longest;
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
 * Colours `code` from where `from` left off, telling `onColoured` after each slice, until there is
 * no more to colour or it is stopped. Answers the way to stop. A block that carries on with its
 * language loaded gets its first slice before this returns, so a streaming block's new text is
 * never drawn plain first.
 */
export function colour(
  language: CodeLanguage,
  code: string,
  from: ColouredCode | null,
  onColoured: (coloured: ColouredCode) => void,
): () => void {
  if (from?.stage === 'gave-up' || isGivenUp(language)) return () => undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const step = (tokenizer: Tokenizer, at: ColouredCode | null) => {
    if (stopped) return;
    let coloured: ColouredCode;
    try {
      coloured = advance(tokenizer, language, at, code);
    } catch {
      // A grammar that fails on this text leaves it as it is drawn: what is coloured, then plain.
      coloured = { ...(at ?? uncoloured(language, 0)), stage: 'gave-up' };
    }
    if (coloured.stage === 'gave-up') givenUp.set(language, (givenUp.get(language) ?? 0) + 1);
    onColoured(coloured);
    if (coloured.stage === 'partial') timer = setTimeout(() => step(tokenizer, coloured), 0);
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
