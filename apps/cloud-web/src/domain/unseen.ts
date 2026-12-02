/*
 * Characters a person cannot see in a text someone else wrote (CON-268): the format characters
 * (zero-width spaces and joiners, the byte-order mark, the bidirectional marks, embeddings,
 * overrides and isolates, the tag characters), the variation selectors and the Hangul fillers.
 * Such a character can hide an instruction from the person while an agent still reads it, or make
 * a name read as another. So the page never drops one: a text that is read draws each as a mark
 * (`UNSEEN_SPECIAL_CHARS`, CodeMirror's `addSpecialChars`), and a name or a line on a row writes
 * each out (`writeOutUnseen`).
 */

/**
 * Every character a reader draws as a mark, on top of the controls CodeMirror marks already. Only
 * its `source` is read, into CodeMirror's own expression.
 */
export const UNSEEN_SPECIAL_CHARS =
  /[\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u{115F}\u{1160}\u{3164}]/gu;

/** Those, and the controls, which a line of text never holds either. */
const WRITTEN_OUT = /[\p{Cc}\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u{115F}\u{1160}\u{3164}]/gu;

/**
 * The characters that can make a text read other than it is: the tag characters, which carry
 * text no font draws, and the bidirectional controls, which reorder what is drawn around them.
 */
const DECEIVING = /[\u{E0000}-\u{E007F}\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;

/** How a character is written out: `[U+200B]`. */
export function writtenOut(character: string): string {
  const code = character.codePointAt(0) ?? 0;
  return `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`;
}

/** `text` with every character a person cannot see written out, so it can be seen. */
export function writeOutUnseen(text: string): string {
  return text.replaceAll(WRITTEN_OUT, writtenOut);
}

/** Whether a text holds a character that can make it read other than it is. */
export function holdsDeceiving(text: string): boolean {
  return DECEIVING.test(text);
}

/**
 * Space as a line folds it: the spaces, tabs and line breaks of every script. Not the byte-order
 * mark, which JavaScript's `\s` counts as space and which would vanish into one.
 */
const SPACE =
  /[\t\n\v\f\r \u{A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}]+/gu;

/**
 * A text someone else wrote, on one line: every run of space is one space, the line has none at
 * its ends, it is cut to `max` characters (`…` at its end), and every character a person cannot
 * see is written out.
 */
export function oneLineOf(text: string, max: number): string {
  const line = text.replaceAll(SPACE, ' ').replace(/^ /, '').replace(/ $/, '');
  const characters = Array.from(line);
  const cut =
    characters.length <= max
      ? line
      : `${characters
          .slice(0, max - 1)
          .join('')
          .replace(/ $/, '')}…`;
  return writeOutUnseen(cut);
}
