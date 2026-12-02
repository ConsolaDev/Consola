/** A piece of a text, and whether a search matched it. */
export type MatchedPart = { text: string; matched: boolean };

/**
 * A text cut into the pieces a search matched and those it did not, whole and in order, so a row
 * can mark the letters that were typed. Every word of the query counts, in any case, as
 * `matchesSearch` reads them. No regular expression is built from either text.
 */
export function matchedParts(text: string, query: string): MatchedPart[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const held = text.toLowerCase();
  // A letter whose lower case is longer would put every mark after it in the wrong place.
  if (words.length === 0 || held.length !== text.length) return [{ text, matched: false }];
  const marks = new Array<boolean>(text.length).fill(false);
  for (const word of words) {
    for (let at = held.indexOf(word); at !== -1; at = held.indexOf(word, at + word.length)) {
      marks.fill(true, at, at + word.length);
    }
  }
  const parts: MatchedPart[] = [];
  for (let at = 0; at < text.length; ) {
    const matched = marks[at] === true;
    let end = at + 1;
    while (end < text.length && marks[end] === matched) end += 1;
    parts.push({ text: text.slice(at, end), matched });
    at = end;
  }
  return parts.length === 0 ? [{ text, matched: false }] : parts;
}
