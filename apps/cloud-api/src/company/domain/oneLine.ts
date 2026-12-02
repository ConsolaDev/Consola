/*
 * Text the app shows on one line: a title, a summary's first line, what a message says first. One
 * rule for cutting each to its length, counted as a person counts characters (by code point), so
 * an emoji is never cut in half.
 */

/** A run of control characters: line breaks, tabs, escapes. */
export const CONTROLS = /\p{Cc}+/gu;

/** `line` cut to at most `max` characters, an ellipsis ending one that was cut. */
export function cutTo(line: string, max: number): string {
  const characters = [...line];
  if (characters.length <= max) return line;
  return `${characters
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}

/** `text` on one line, every run of control characters a space, trimmed, cut to `max`. */
export function oneLineOf(text: string, max: number): string {
  return cutTo(text.replaceAll(CONTROLS, ' ').trim(), max);
}

/**
 * The first line of `text` that says something, on one line, cut to `max` characters with an
 * ellipsis; empty when it says nothing.
 */
export function firstLineOf(text: string, max: number): string {
  const line =
    text
      .split(/\r\n|\r|\n|\u2028|\u2029/)
      .map((each) => each.replaceAll(CONTROLS, ' ').trim())
      .find((each) => each !== '') ?? '';
  return cutTo(line, max);
}
