/**
 * An answer's Markdown as its copy button copies it: the text the agent wrote, as t3 copies it,
 * less the HTML the view drops whole (comments, scripts and styles), which the person never saw.
 *
 * It is read line by line, in one pass. A line of a code fence is kept as it is, and so is an
 * indented line or one with a code mark, where `<!--` may be text.
 */

const FENCE = /^[\s>*+\-.)\d]*(`{3,}|~{3,})/u;
const DROPPED_BLOCK = /^ {0,3}<(?:(!--)|(script|style)(?=[\s>]|$))/iu;
const END_OF_BLOCK: Readonly<Record<string, string>> = {
  script: '</script>',
  style: '</style>',
};

/** A line without the comments that open and close on it. */
function withoutComments(line: string): string {
  if (line.includes('`') || /^(?: {4}|\t)/u.test(line)) return line;
  let kept = '';
  let at = 0;
  for (;;) {
    const start = line.indexOf('<!--', at);
    // From its own dashes, as `<!-->` is a whole comment.
    const end = start === -1 ? -1 : line.indexOf('-->', start + 2);
    if (end === -1) return kept + line.slice(at);
    kept += line.slice(at, start);
    at = end + 3;
  }
}

export function copyText(markdown: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  /** What ends the dropped block the line is in. */
  let dropping: string | null = null;
  for (const line of markdown.split('\n')) {
    let text = line;
    if (dropping !== null) {
      const end = text.toLowerCase().indexOf(dropping);
      if (end === -1) continue;
      text = text.slice(end + dropping.length);
      dropping = null;
      if (text.trim() === '') continue;
    }
    const opening = FENCE.exec(text);
    const marks = opening?.[1];
    if (fence !== null) {
      // A fence ends at a line of its own marks and nothing after them.
      const alone = opening?.[0].length === text.trimEnd().length;
      if (alone && marks?.startsWith(fence) === true) fence = null;
      kept.push(text);
      continue;
    }
    if (marks !== undefined) {
      fence = marks;
      kept.push(text);
      continue;
    }
    text = withoutComments(text);
    const block = DROPPED_BLOCK.exec(text);
    if (block !== null) {
      const ending = END_OF_BLOCK[block[2]?.toLowerCase() ?? ''] ?? '-->';
      const end = text.toLowerCase().indexOf(ending, text.indexOf('<') + 2);
      if (end === -1) {
        dropping = ending;
        continue;
      }
      text = text.slice(end + ending.length);
    }
    if (text.trim() === '' && line.trim() !== '') continue;
    kept.push(text);
  }
  return kept.join('\n');
}
