/**
 * A line the host read from the folder (its path, a file's name), drawn as text on one line: a
 * control, separator or invisible formatting character (a right-to-left override, a zero-width
 * joiner) is written out as `\u{…}`, so a file's name can neither break the line nor pose as
 * another name.
 */
export function oneLine(text: string): string {
  return text.replace(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`,
  );
}
