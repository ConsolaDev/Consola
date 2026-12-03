/**
 * The highlighter itself, loaded when the first block of code is drawn (`tokens.ts`): Shiki's
 * tokenizer over its JavaScript regex engine, so it runs with no `eval` and no WebAssembly, and
 * each app's page policy stays as it is. It answers tokens, never HTML.
 */
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript';
import {
  codeToTokensBase,
  createShikiPrimitive,
  getLastGrammarStateFromMap,
} from '@shikijs/primitive';
import type { LanguageRegistration, ThemeRegistration } from '@shikijs/primitive';

import { GRAMMARS } from './grammars.ts';
import { PLAIN_SCOPES, TOKEN_KINDS } from './kinds.ts';
import type { CodeLine, CodeToken, TokenKind } from './kinds.ts';
import type { CodeLanguage } from './languages.ts';

const KINDS = Object.keys(TOKEN_KINDS) as TokenKind[];
/** A kind's colour in the theme, which only says which kind a token is: the page's CSS colours it. */
const colorOf = (index: number) => `#${(index + 1).toString(16).padStart(6, '0')}`;
const KIND_OF_COLOR = new Map(KINDS.map((kind, index) => [colorOf(index), kind]));

const THEME_NAME = 'consola-kinds';
const THEME: ThemeRegistration = {
  name: THEME_NAME,
  type: 'dark',
  fg: '#000000',
  bg: '#ffffff',
  settings: [
    { settings: { foreground: '#000000', background: '#ffffff' } },
    { scope: PLAIN_SCOPES, settings: { foreground: '#000000' } },
    ...KINDS.map((kind, index) => ({
      scope: [...TOKEN_KINDS[kind]],
      settings: { foreground: colorOf(index) },
    })),
  ],
};

const shiki = createShikiPrimitive({
  engine: createJavaScriptRegexEngine({ forgiving: true }),
  langs: [],
  themes: [THEME],
  warnings: false,
});

/** A line's tokens, its text exact: a token list that is not the line's text is the line, plain. */
function lineOf(
  text: string,
  ending: string,
  tokens: ReadonlyArray<{ readonly content: string; readonly color?: string | undefined }>,
): CodeLine {
  const pieces: CodeToken[] = [];
  const add = (piece: string, kind: TokenKind | null) => {
    if (piece === '') return;
    const last = pieces.at(-1);
    // A space has no colour, so it joins whatever is before it.
    if (last !== undefined && (last.kind === kind || piece.trim() === '')) {
      pieces[pieces.length - 1] = { text: last.text + piece, kind: last.kind };
    } else {
      pieces.push({ text: piece, kind });
    }
  };
  if (tokens.map((token) => token.content).join('') === text) {
    for (const { content, color } of tokens) {
      add(content, KIND_OF_COLOR.get(color?.toLowerCase() ?? '') ?? null);
    }
  } else {
    add(text, null);
  }
  add(ending, null);
  return pieces;
}

const GO_ONE_LINE_STRUCT = String.raw`(?<=\{)((?:\s*(?:(?:\w+,\s*)+{0,1}\w+\s+)?`;

/**
 * A grammar's regex that a short hostile line would hold the page with, in the form used instead.
 * Nothing can stop a regex half way, so the two kinds that fuzzing found to take exponential time
 * (`tokens.test.ts` keeps it so) never run:
 *
 * - CSS's and SCSS's escapes (`\\(?:\h{1,6}|.)`) match one text in many ways. `\\.` matches the same
 *   names in one, since the hex digits after the first are letters of the name anyway.
 * - Go's rule for a struct written on one line nests a repeat in a repeat. It matches nothing.
 */
export function safeRegex(pattern: string): string {
  if (pattern.startsWith(GO_ONE_LINE_STRUCT)) return '(?!)';
  return pattern.replaceAll(String.raw`\\(?:\h{1,6}|.)`, String.raw`\\.`);
}

const REGEX_KEYS = new Set(['match', 'begin', 'end', 'while']);

/** A grammar with every regex in it safe, copied. */
function withSafeRegexes<Part>(part: Part): Part {
  if (Array.isArray(part)) return part.map(withSafeRegexes) as Part;
  if (part === null || typeof part !== 'object') return part;
  return Object.fromEntries(
    Object.entries(part).map(([key, value]) => [
      key,
      REGEX_KEYS.has(key) && typeof value === 'string' ? safeRegex(value) : withSafeRegexes(value),
    ]),
  ) as Part;
}

const safeGrammars = new Map<string, LanguageRegistration>();

/** The grammar Shiki is given: safe, and the same object each time one is asked for. */
function safeGrammar(registration: LanguageRegistration): LanguageRegistration {
  const made = safeGrammars.get(registration.name);
  if (made !== undefined) return made;
  // A grammar that comes later must not change one already in use: a state kept between two
  // updates belongs to the grammar it was read from.
  const safe = { ...withSafeRegexes(registration), embeddedLangsLazy: [] };
  safeGrammars.set(registration.name, safe);
  return safe;
}

/** Where a language's grammar stands after a line; opaque to whoever keeps it. */
export type LineState = ReturnType<typeof getLastGrammarStateFromMap>;

/**
 * Colours lines of one language, each from where the lines before it left off. A line that takes
 * longer than `limitMs` is coloured as far as it got.
 */
export type Tokenizer = (
  text: string,
  state: LineState,
  limitMs: number,
) => { readonly lines: readonly CodeLine[]; readonly state: LineState };

/** A language's tokenizer. Rejects when its grammar cannot be loaded. */
export async function loadTokenizer(language: CodeLanguage): Promise<Tokenizer> {
  const { default: registrations } = await GRAMMARS[language]();
  shiki.loadLanguageSync(...registrations.map(safeGrammar));
  return (text, state, limitMs) => {
    const tokens = codeToTokensBase(shiki, text, {
      lang: language,
      theme: THEME_NAME,
      // Zero would be no limit.
      tokenizeTimeLimit: Math.max(1, limitMs),
      ...(state === undefined ? {} : { grammarState: state }),
    });
    const parts = text.split(/(\r?\n)/u);
    return {
      lines: tokens.map((line, index) =>
        lineOf(parts[index * 2] ?? '', parts[index * 2 + 1] ?? '', line),
      ),
      state: getLastGrammarStateFromMap(tokens),
    };
  };
}
