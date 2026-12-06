/** A proposed plan's title and the rest of it, as t3's plan card reads them. */

export interface Plan {
  /** Its first heading, or null. */
  readonly title: string | null;
  /** The plan without that heading, when the plan opens with it. */
  readonly body: string;
}

/** A longer line is no heading. */
const MAX_HEADING_CHARS = 400;
const HEADING_MARKS = /^ {0,3}#{1,6}[ \t]/u;
const FENCE = /^ {0,3}(`{3,}|~{3,})/u;

/** A heading's text, without its marks, or null. Its end is read by hand: no regex looks back. */
function headingOf(line: string): string | null {
  if (line.length > MAX_HEADING_CHARS) return null;
  const marks = HEADING_MARKS.exec(line)?.[0];
  if (marks === undefined) return null;
  const text = line.slice(marks.length).trim();
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end -= 1;
  // Closing marks stand apart from the words (`# Title #`), or are the words' own (`# C#`).
  const closed = end === 0 || text[end - 1] === ' ' || text[end - 1] === '\t';
  const title = closed ? text.slice(0, end).trim() : text;
  return title === '' ? null : title;
}

export function readPlan(markdown: string): Plan {
  const lines = markdown.split(/\r?\n/u);
  let fence: string | null = null;
  let opens = true;
  for (const [index, line] of lines.entries()) {
    const marks = FENCE.exec(line)?.[1];
    if (fence !== null) {
      // A fence ends at a line of its own marks, at least as many, and nothing else.
      if (marks?.startsWith(fence) === true && marks === line.trim()) fence = null;
      continue;
    }
    if (marks !== undefined) {
      fence = marks;
      opens = false;
      continue;
    }
    const title = headingOf(line);
    if (title !== null) {
      return {
        title,
        body: opens
          ? lines
              .slice(index + 1)
              .join('\n')
              .trim()
          : markdown,
      };
    }
    if (line.trim() !== '') opens = false;
  }
  return { title: null, body: markdown };
}
