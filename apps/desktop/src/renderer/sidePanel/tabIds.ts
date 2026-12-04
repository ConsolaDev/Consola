/**
 * What a side panel tab's id says. A kind that allows one tab per session
 * names its tab by its own id (`files`). A numbered kind, which allows many,
 * names each of its tabs `<kind>:<n>` (`terminal:2`), with `n` a whole number
 * from 1, so the id alone says which kind a tab is and which of them it is.
 * The "+" list's placeholder has an id of its own, which is neither.
 *
 * Pure, with no imports, so the layout, its repair and the kinds can all
 * read ids without reading each other.
 */

/** The id of a numbered kind's tab `n`. */
export function numberedTab(kind: string, n: number): string {
  return `${kind}:${n}`;
}

/** The kind a tab id belongs to: everything before its first `:`, or the whole id. */
export function kindOfTab(tab: string): string {
  const colon = tab.indexOf(':');
  return colon === -1 ? tab : tab.slice(0, colon);
}

/**
 * The number of a numbered kind's tab, or undefined for any other id. Only
 * the canonical form counts (`terminal:2`, never `terminal:02` or
 * `terminal:2.0`), so one tab has exactly one id.
 */
export function tabNumber(tab: string): number | undefined {
  const colon = tab.indexOf(':');
  if (colon === -1) return undefined;
  const digits = tab.slice(colon + 1);
  if (!/^[1-9]\d*$/.test(digits)) return undefined;
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : undefined;
}
