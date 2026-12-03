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
import type { ThemeRegistration } from '@shikijs/primitive';

import { GRAMMARS } from './grammars.ts';
import { PLAIN_SCOPES, TOKEN_KINDS } from './kinds.ts';
import type { CodeLine, CodeToken, TokenKind } from './kinds.ts';
import type { CodeLanguage } from './languages.ts';

/** A line longer than this is drawn plain: a grammar's regexes can take long on one. */
const MAX_LINE_CHARS = 1000;
/**
 * The most one line may take before the rest of it is drawn plain. A language's first lines are
 * its slowest, as its regexes are made when they are first used.
 */
const LINE_TIME_LIMIT_MS = 500;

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

/** Where a language's grammar stands after a line; opaque to whoever keeps it. */
export type LineState = ReturnType<typeof getLastGrammarStateFromMap>;

/** Colours lines of one language, each from where the lines before it left off. */
export type Tokenizer = (
  text: string,
  state: LineState,
) => { readonly lines: readonly CodeLine[]; readonly state: LineState };

/** A language's tokenizer. Rejects when its grammar cannot be loaded. */
export async function loadTokenizer(language: CodeLanguage): Promise<Tokenizer> {
  const { default: registrations } = await GRAMMARS[language]();
  // A grammar that comes later must not change one already in use: a state kept between two
  // updates belongs to the grammar it was read from.
  shiki.loadLanguageSync(
    ...registrations.map((registration) => ({ ...registration, embeddedLangsLazy: [] })),
  );
  return (text, state) => {
    const tokens = codeToTokensBase(shiki, text, {
      lang: language,
      theme: THEME_NAME,
      tokenizeMaxLineLength: MAX_LINE_CHARS,
      tokenizeTimeLimit: LINE_TIME_LIMIT_MS,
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
