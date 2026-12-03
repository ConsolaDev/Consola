/**
 * How much Markdown the view formats. The parser is fast on ordinary text, but a short hostile one
 * can hold the page for a minute or overflow its stack (`*a ` ten thousand times, `- ` nested a
 * thousand deep). Nothing can stop it half way, so a text is checked first, in two steps:
 *
 * - `withinLimits` reads the source once, before it is parsed, and counts what makes the parser
 *   slow: nesting, and the marks that its inline rules compare with each other.
 * - `limitTree` walks the parsed tree, before its HTML is parsed, and counts what makes the HTML
 *   parser slow: depth, tags, and formatting tags left open, which it opens again in every block.
 *
 * A text over a limit is drawn as plain text instead. The limits are far above what people and
 * agents write, and code in a fence counts for nothing. What they cost at most was measured by
 * fuzzing (`limits.test.ts`, `AGENTS.md`).
 */

/** Quotes and lists inside each other on one line. */
const MAX_LINE_DEPTH = 40;
/** How far in a list's or quote's line may start, which is how deep it can be by indentation. */
const MAX_LINE_INDENT = 160;
/** Marks in the whole text: lines, and everything inline that Markdown gives a meaning. */
const MAX_MARKS = 4000;
/** Cells and rows of tables: the parser's table rule takes time by their square. */
const MAX_TABLE_MARKS = 1200;
/**
 * Emphasis marks and brackets of one paragraph are compared with each other, so they cost by the
 * square of how many there are: the sum of those squares, over the paragraphs.
 */
const MAX_SQUARES = 400_000;
/** A backtick looks for its pair to the end of its paragraph: backticks times letters, summed. */
const MAX_CODE_SEARCH = 6_000_000;
/** The same for a word with no space in it, which the rules for addresses and emails try to read. */
const MAX_WORD_SQUARES = 40_000_000;

/** What a blank line counts for. */
const BLANK_LINE = 0.05;

const isSpace = (code: number) => code === 32 || code === 9;
const isDigit = (code: number) => code >= 48 && code <= 57;

/** An HTML block that only its own end closes, so a blank line does not end it. */
const LONG_HTML = /^<(?:[!?]|(?:script|pre|style|textarea)(?:[\s>]|$))/iu;
const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})/u;
const TABLE_RULE = /^[\s>|:-]*-[\s|:-]*$/u;

/** Whether the parser reads `text` in reasonable time. Reads it once, letter by letter. */
export function withinLimits(text: string): boolean {
  let marks = 0;
  let tableMarks = 0;
  let squares = 0;
  let wordSquares = 0;
  /** Of the paragraph under way: its emphasis marks and its brackets. */
  let emphasis = 0;
  let brackets = 0;
  let backticks = 0;
  let letters = 0;
  let codeSearch = 0;
  /** The paragraph under way holds a table's rule, so each of its lines is a row. */
  let table = false;
  /** The marks of the fence the line is in. */
  let fence: string | null = null;
  // Inside HTML a fence's marks are text, so only a fence that surely is one is taken for one.
  let html = false;
  let longHtml = false;

  const endParagraph = () => {
    squares += emphasis * emphasis + brackets * brackets;
    codeSearch += backticks * letters;
    emphasis = 0;
    brackets = 0;
    backticks = 0;
    letters = 0;
    table = false;
  };

  for (let start = 0; start < text.length; ) {
    if (
      marks > MAX_MARKS ||
      tableMarks > MAX_TABLE_MARKS ||
      wordSquares > MAX_WORD_SQUARES ||
      squares + emphasis * emphasis + brackets * brackets > MAX_SQUARES ||
      codeSearch + backticks * letters > MAX_CODE_SEARCH
    ) {
      return false;
    }
    const found = text.indexOf('\n', start);
    const end = found === -1 ? text.length : found;
    const next = end + 1;

    if (fence !== null) {
      const line = text.slice(start, end).trimEnd();
      const closing = line.trimStart();
      const indent = line.length - closing.length;
      if (
        indent <= 3 &&
        !line.slice(0, indent).includes('\t') &&
        closing.startsWith(fence) &&
        closing === (fence[0] ?? '').repeat(closing.length)
      ) {
        fence = null;
      }
      start = next;
      continue;
    }

    // The line's quotes and lists, then where its words start.
    let at = start;
    let depth = 0;
    let bullet = false;
    for (;;) {
      while (at < end && isSpace(text.charCodeAt(at))) at += 1;
      const code = text.charCodeAt(at);
      if (at >= end) break;
      if (code === 62 /* > */) {
        depth += 1;
        at += 1;
        continue;
      }
      let after = at;
      if (code === 42 /* * */ || code === 43 /* + */ || code === 45 /* - */) after = at + 1;
      else if (isDigit(code)) {
        let digit = at;
        while (digit < end && digit - at < 10 && isDigit(text.charCodeAt(digit))) digit += 1;
        const mark = text.charCodeAt(digit);
        if (mark === 46 /* . */ || mark === 41 /* ) */) after = digit + 1;
      }
      if (after === at || (after < end && !isSpace(text.charCodeAt(after)))) break;
      if (depth === 0 && after === at + 1 && at - start <= 3 && !isDigit(code)) bullet = true;
      depth += 1;
      at = after;
    }
    if (depth > MAX_LINE_DEPTH || (depth > 0 && at - start > MAX_LINE_INDENT)) return false;
    marks += depth;

    if (at >= end && depth === 0) {
      // A blank line ends the paragraph.
      endParagraph();
      html = false;
      marks += BLANK_LINE;
      start = next;
      continue;
    }
    marks += 1;
    // So does a bullet with words after it, but for one far enough in to be the paragraph's own.
    if (bullet && at < end) endParagraph();
    letters += end - start;

    if (text.charCodeAt(at) === 60 /* < */) {
      html = true;
      if (LONG_HTML.test(text.slice(at, at + 12))) longHtml = true;
    }
    if (!html && !longHtml && at === start) {
      const first = text.charCodeAt(at);
      if (first === 96 /* ` */ || first === 126 /* ~ */) {
        const opening = FENCE.exec(text.slice(start, end))?.[1];
        if (opening !== undefined) {
          endParagraph();
          marks += 1;
          fence = opening;
          start = next;
          continue;
        }
      }
    }

    if (!table && TABLE_RULE.test(text.slice(start, Math.min(end, start + 2000)))) table = true;
    if (table) tableMarks += 1;

    let word = 0;
    let run = 0;
    for (; at < end; at += 1) {
      const code = text.charCodeAt(at);
      word = code > 32 && code < 127 ? word + 1 : 0;
      if (
        word > 0 &&
        (at + 1 >= end || !(text.charCodeAt(at + 1) > 32 && text.charCodeAt(at + 1) < 127))
      ) {
        wordSquares += word * word;
      }
      switch (code) {
        case 42: // *
        case 95: // _
        case 126: // ~
          // A run of one mark is one mark.
          if (run !== code) {
            marks += 1;
            emphasis += 1;
          }
          run = code;
          continue;
        case 96: // `
          if (run !== code) {
            marks += 1;
            backticks += 1;
          }
          run = code;
          continue;
        case 91: // [
        case 93: // ]
          marks += 0.5;
          brackets += 1;
          break;
        case 124: // |
          marks += 1;
          tableMarks += 1;
          break;
        case 60: // <
          marks += 0.5;
          break;
        case 38: // &
          marks += 0.25;
          break;
        case 64: // @
          marks += 1;
          break;
        case 58: // :
          if (text.charCodeAt(at + 1) === 47 /* / */) marks += 1;
          break;
        case 119: // w
          if (text.charCodeAt(at + 1) === 46 /* . */) marks += 1;
          break;
        default:
          break;
      }
      run = 0;
    }
    start = next;
  }
  endParagraph();
  return (
    marks <= MAX_MARKS &&
    tableMarks <= MAX_TABLE_MARKS &&
    wordSquares <= MAX_WORD_SQUARES &&
    squares <= MAX_SQUARES &&
    codeSearch <= MAX_CODE_SEARCH
  );
}

const MAX_TREE_DEPTH = 100;
/** What the tree costs to parse as HTML and to draw: its nodes, each with the tags open around it. */
const MAX_TREE_COST = 8000;

/** Tags with no end of their own, which nest nothing. */
const VOID =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr|p|li|dt|dd|tr|td|th|tbody|thead|tfoot|option)$/u;
/** Tags the HTML parser opens again in the next block while they are left open. */
const FORMATTING = /^(?:a|b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u)$/u;
const TAG = /<(\/?)([a-z][a-z0-9-]*)/giu;

/** A node of the Markdown tree, as far as it is looked at here. */
interface TreeNode {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly TreeNode[];
}

/** Throws for a tree over the limits. A remark plugin, the last of them. */
export function limitTree() {
  return (tree: TreeNode): void => {
    let cost = 0;
    let open = 0;
    let formatting = 0;
    const spend = (amount: number) => {
      cost += amount;
      if (cost > MAX_TREE_COST) throw new Error('too much to draw');
    };
    const waiting: Array<readonly [node: TreeNode, depth: number]> = [[tree, 0]];
    for (;;) {
      const item = waiting.pop();
      if (item === undefined) return;
      const [node, depth] = item;
      if (depth + open > MAX_TREE_DEPTH) throw new Error('nested too deeply');
      spend(1 + formatting);
      if (node.type === 'html') {
        for (const [, closes, named] of (node.value ?? '').matchAll(TAG)) {
          const name = (named ?? '').toLowerCase();
          const step = closes === '' ? 1 : -1;
          if (FORMATTING.test(name)) formatting = Math.max(0, formatting + step);
          if (!VOID.test(name)) open = Math.max(0, open + step);
          if (depth + open > MAX_TREE_DEPTH) throw new Error('nested too deeply');
          spend(1 + formatting);
        }
      }
      // In the text's own order, so a tag left open is known to what comes after it.
      const children = node.children ?? [];
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (child !== undefined) waiting.push([child, depth + 1]);
      }
    }
  };
}
