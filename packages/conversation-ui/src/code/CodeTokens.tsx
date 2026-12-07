/**
 * Code as text, coloured: plain at once, then in the colours of its language once that has
 * loaded (`tokens.ts`). It draws the text alone, for the caller's own `<pre>` or `<code>`; its
 * colours change nothing of how the text is laid out, so nothing moves as they come. A language
 * with no grammar, one that fails to load and the end of a very long text stay plain.
 *
 * Whoever wrote the code, it is drawn as text: React elements, never an HTML string.
 */
import { memo, useLayoutEffect, useRef, useState } from 'react';

import type { CodeLine } from './kinds.ts';
import { codeLanguage } from './languages.ts';
import type { CodeLanguage } from './languages.ts';
import { colour, keepColours, keptColours, keptStart } from './tokens.ts';
import type { ColouredCode } from './tokens.ts';

/** One line. A block that grows draws its new lines alone, since the others stay the same object. */
const Line = memo(function Line({ line }: { readonly line: CodeLine }) {
  let at = 0;
  return line.map(({ text, kind }) => {
    const key = at;
    at += text.length;
    return kind === null ? (
      text
    ) : (
      <span className={`cui-code-${kind}`} key={key}>
        {text}
      </span>
    );
  });
});

/** The colours to draw `code` with now: as far as they are known for its start. */
function useColours(code: string, language: CodeLanguage | null): ColouredCode | null {
  const [latest, setLatest] = useState<ColouredCode | null>(null);
  /** What the block was last coloured as, and whole, for the next text to carry on from. */
  const held = useRef<{ code: string; coloured: ColouredCode | null } | null>(null);
  const known = language === null ? undefined : keptColours(language, code);

  const settled = known !== undefined && known.stage !== 'partial';

  useLayoutEffect(() => {
    if (language === null || code === '') return;
    if (settled) {
      held.current = { code, coloured: keptColours(language, code) ?? null };
      return;
    }
    const before = held.current;
    const grewFrom = before !== null && code.startsWith(before.code) ? before.code : undefined;
    const from =
      before?.coloured?.language === language ? before.coloured : keptStart(language, code);
    return colour(language, code, from, (coloured) => {
      held.current = { code, coloured };
      keepColours(code, coloured, grewFrom);
      setLatest(coloured);
    });
  }, [code, language, settled]);

  return known ?? (latest?.language === language ? latest : null);
}

export interface CodeTokensProps {
  /** The code, drawn exactly as it is. */
  readonly code: string;
  /** Its language, by any name people write for it (`ts`, `bash`, `shellscript`); plain without. */
  readonly language?: string | null | undefined;
}

function CodeTokensView({ code, language }: CodeTokensProps) {
  const colours = useColours(code, codeLanguage(language));
  // Colours of an earlier text count only while this one still starts with it.
  if (colours === null || !code.startsWith(colours.text)) return code;
  const rest = code.slice(colours.text.length);
  const last = colours.last !== null && rest.startsWith(colours.last.text) ? colours.last : null;
  return (
    <>
      {colours.lines.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line is its place in the text
        <Line key={index} line={line} />
      ))}
      {last?.lines.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line is its place in the text
        <Line key={colours.lines.length + index} line={line} />
      ))}
      {last === null ? rest : rest.slice(last.text.length)}
    </>
  );
}

export const CodeTokens = memo(CodeTokensView);
