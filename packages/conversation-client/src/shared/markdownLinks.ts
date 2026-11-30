/**
 * Markdown links and images written as their text, read in one pass. Each function stands for a
 * regular expression that tried every `[` of a long run with no link after it to the end of the
 * text, so its time was the square of the text's length (CodeQL's js/polynomial-redos), and
 * answers as it did.
 */

const isLineTerminator = (char: string): boolean =>
  char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029';

/**
 * `markdown` with each link `[text](target)` or image `![text](target)` that `minText` and
 * `targetEnd` accept replaced by its text. `targetEnd` gives the index of the `)` that closes the
 * target whose characters start at `from`, or -1, and is asked once per `](`.
 */
function linksAsTextWith(
  markdown: string,
  minText: number,
  targetEnd: (from: number) => number,
): string {
  let result = '';
  let copied = 0;
  // The first `]` after the `[` last looked at, kept while ahead, and its target's end.
  let close = -1;
  let end = -1;
  let bracket = markdown.indexOf('[');
  while (bracket !== -1) {
    if (close <= bracket) {
      close = markdown.indexOf(']', bracket + 1);
      if (close === -1) break;
      end = markdown.charAt(close + 1) === '(' ? targetEnd(close + 2) : -1;
    }
    if (end === -1 || close - bracket - 1 < minText) {
      bracket = markdown.indexOf('[', bracket + 1);
      continue;
    }
    const start =
      bracket - 1 >= copied && markdown.charAt(bracket - 1) === '!' ? bracket - 1 : bracket;
    result += markdown.slice(copied, start) + markdown.slice(bracket + 1, close);
    copied = end + 1;
    bracket = markdown.indexOf('[', copied);
  }
  return result + markdown.slice(copied);
}

/** Each link or image as its text: `markdown.replaceAll(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')`. */
export function linksAsText(markdown: string): string {
  // The first `)` from where the last target started, kept while ahead; -1 once there is none.
  let paren = -2;
  return linksAsTextWith(markdown, 0, (from) => {
    if (paren === -2 || (paren !== -1 && paren < from)) paren = markdown.indexOf(')', from);
    return paren;
  });
}

/**
 * Where a target that may hold escapes (`\)`) and one level of parentheses closes, as
 * `(?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)` reads it from `from`: the index of its `)`, or -1.
 * A backslash escapes any character but a line terminator.
 */
function balancedTargetEnd(markdown: string, from: number): number {
  let depth = 0;
  let index = from;
  while (index < markdown.length) {
    const char = markdown.charAt(index);
    if (char === '\\') {
      if (index + 1 >= markdown.length || isLineTerminator(markdown.charAt(index + 1))) return -1;
      index += 2;
      continue;
    }
    if (char === '(') {
      if (depth === 1) return -1;
      depth = 1;
    } else if (char === ')') {
      if (depth === 0) return index;
      depth = 0;
    }
    index += 1;
  }
  return -1;
}

/**
 * Each link or image with text as its text, its target allowed escapes and one level of
 * parentheses: `markdown.replaceAll(/!?\[([^\]]+)\]\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)/g, '$1')`.
 */
export function linksWithTextAsText(markdown: string): string {
  return linksAsTextWith(markdown, 1, (from) => balancedTargetEnd(markdown, from));
}
