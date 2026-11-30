/**
 * Scans of text that take time in proportion to its length, whatever it holds, for what a
 * regular expression would otherwise do with backtracking. A run anchored to the end
 * (`/[./_-]+$/`) is tried from every character of a long run that does not reach the end, and two
 * quantifiers that can take the same characters (`/\s+(?:complete|completed)\s*$/i`) try every
 * split of them: either takes time in the square of the run, so a tool's output or a provider's
 * title can stall the thread. Each scan names the expression it stands for and answers as it did.
 */

const WHITESPACE = /\s/;

/** Whether `char`, one UTF-16 unit, is one `\s` matches: white space or a line terminator. */
export const isWhitespace = (char: string): boolean => WHITESPACE.test(char);

/** Whether `value` holds a line terminator, the characters `.` never matches. */
export const hasLineTerminator = (value: string): boolean => /[\n\r\u2028\u2029]/.test(value);

/**
 * Where the run of characters `charClass` matches ends `value`: `/[…]+$/.exec(value)?.index`, or
 * `value.length` for none. `charClass` matches one character, as `/[./_-]/` does, with no `g` or
 * `y` flag.
 */
function endRunStart(value: string, charClass: RegExp): number {
  let start = value.length;
  while (start > 0 && charClass.test(value.charAt(start - 1))) start -= 1;
  return start;
}

/** `value` without the run of characters `charClass` matches at its end: `value.replace(/[…]+$/, '')`. */
export function trimEndMatching(value: string, charClass: RegExp): string {
  return value.slice(0, endRunStart(value, charClass));
}

/** The run of characters `charClass` matches at the end of `value`: `/[…]+$/.exec(value)?.[0] ?? ''`. */
export function endRunMatching(value: string, charClass: RegExp): string {
  return value.slice(endRunStart(value, charClass));
}

/** `value` without the run of characters `charClass` matches at its start: `value.replace(/^[…]+/, '')`. */
export function trimStartMatching(value: string, charClass: RegExp): string {
  let start = 0;
  while (start < value.length && charClass.test(value.charAt(start))) start += 1;
  return value.slice(start);
}

/**
 * `value` without the runs of characters `charClass` matches at either end:
 * `value.replaceAll(/^[…]+|[…]+$/g, '')`.
 */
export function trimMatching(value: string, charClass: RegExp): string {
  return trimEndMatching(trimStartMatching(value, charClass), charClass);
}

/**
 * `value` without its last word, when `word` matches it, and without the white space around it:
 * `value.replace(/\s+(?:complete|completed)\s*$/i, '')` is
 * `withoutLastWord(value, /^(?:complete|completed)$/i)`. `word` is anchored at both ends and
 * matches no white space, so the word it matches is the last run of other characters, which needs
 * white space before it.
 */
export function withoutLastWord(value: string, word: RegExp): string {
  let end = value.length;
  while (end > 0 && isWhitespace(value.charAt(end - 1))) end -= 1;
  let start = end;
  while (start > 0 && !isWhitespace(value.charAt(start - 1))) start -= 1;
  if (start === 0 || start === end || !word.test(value.slice(start, end))) return value;
  let cut = start - 1;
  while (cut > 0 && isWhitespace(value.charAt(cut - 1))) cut -= 1;
  return value.slice(0, cut);
}

/**
 * An MCP tool's name split as Claude qualifies it, `mcp__<server>__<tool>`:
 * `/^mcp__(.+?)__(.+)$/i.exec(name)`. The server is everything up to the first `__` after its
 * first character, and neither part may hold a line terminator.
 */
export function splitQualifiedMcpToolName(
  name: string,
): { readonly server: string; readonly tool: string } | undefined {
  if (!/^mcp__/i.test(name) || hasLineTerminator(name)) return undefined;
  const separator = name.indexOf('__', 6);
  if (separator === -1 || separator + 2 >= name.length) return undefined;
  return { server: name.slice(5, separator), tool: name.slice(separator + 2) };
}
