/**
 * Placeholders in a text someone else wrote, as Claude Code's files write them: `${NAME}` for a
 * value the person fills in, and `${NAME:-default}` for one with a value to start from.
 */

const PLACEHOLDER = /\$\{([^}]*)\}/g;

/** A placeholder's name and the value it starts from, or null when it has none. */
function read(inside: string): { name: string; start: string | null } {
  const at = inside.indexOf(':-');
  return at === -1
    ? { name: inside.trim(), start: null }
    : { name: inside.slice(0, at).trim(), start: inside.slice(at + 2) };
}

/** The names of the placeholders left in `text`, in order, each once. */
export function placeholdersIn(text: string): string[] {
  const names = [...text.matchAll(PLACEHOLDER)].map((match) => read(match[1] ?? '').name);
  return [...new Set(names)];
}

/** The names of the placeholders in `text`, in order, each as often as it is written. */
export function placeholderSlots(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => read(match[1] ?? '').name);
}

/** Whether any is left, a half-written one included. */
export function hasPlaceholder(text: string): boolean {
  return text.includes('${');
}

/** `text` with every placeholder that has a value to start from filled in with it. */
export function withDefaults(text: string): string {
  return text.replaceAll(PLACEHOLDER, (whole, inside: string) => read(inside).start ?? whole);
}

/** The text's fixed pieces, what is between its placeholders. */
export function fixedPieces(text: string): string[] {
  const pieces: string[] = [];
  let at = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    pieces.push(text.slice(at, match.index));
    at = match.index + match[0].length;
  }
  return [...pieces, text.slice(at)];
}
