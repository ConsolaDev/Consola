/** A proposed plan's title and the rest of it, as t3's plan card reads them. */

export interface Plan {
  /** Its first heading, or null. */
  readonly title: string | null;
  /** The plan without that heading, when the plan opens with it. */
  readonly body: string;
}

const HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u;
const FENCE = /^ {0,3}(`{3,}|~{3,})/u;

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
    const title = HEADING.exec(line)?.[1];
    if (title !== undefined) {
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
