/**
 * How much Markdown the view formats. The parser is fast on ordinary text, but a short hostile one
 * can hold the page for a minute or overflow its stack (`*a ` ten thousand times, `- ` nested a
 * thousand deep). Nothing can stop it half way, so a text is checked first, in two steps:
 *
 * - `withinLimits` reads the source once, before it is parsed, and counts what makes the parser
 *   slow: nesting, and the marks that its rules compare with each other.
 * - `limitTree` walks the parsed tree, before its HTML is parsed, and counts what makes the HTML
 *   parser slow: depth, tags, and formatting tags, which it opens again in every block.
 *
 * A text over a limit is drawn as plain text instead. Two rules keep the counts from being fooled:
 * every line counts the same, code or not, so nothing depends on where a fence starts or ends; and
 * nothing is ever taken off a count, so a closing mark the parser does not honour changes nothing.
 * The limits leave room for what people and agents write, code included. What a text costs at most
 * was measured by fuzzing (`limits.test.ts`, `AGENTS.md`).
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
const MAX_SQUARES = 640_000;
/** A backtick looks for its pair to the end of its paragraph: backticks times letters, summed. */
const MAX_CODE_SEARCH = 12_000_000;
/** A word with no space in it, squared: the rules for addresses and emails try to read each. */
const MAX_WORD_SQUARES = 40_000_000;

/** What a block of code or a table counts for, with its frame and its buttons. */
const FRAMED = 20;
/** What a line of words counts for, and a blank one. */
const LINE = 0.25;
const BLANK_LINE = 0.05;

const isSpace = (code: number) => code === 32 || code === 9;
const isDigit = (code: number) => code >= 48 && code <= 57;
const isWord = (code: number) => isDigit(code) || ((code | 32) >= 97 && (code | 32) <= 122);
const isInk = (code: number) => code > 32 && code < 127;

const TABLE_RULE = /^[\s>|:-]*-[\s|:-]*$/u;

/** Whether the parser reads `source` in reasonable time. Reads it once, letter by letter. */
export function withinLimits(source: string): boolean {
  // Where the parser ends a line.
  const text = source.includes('\r') ? source.replaceAll(/\r\n?/gu, '\n') : source;
  let marks = 0;
  let tableMarks = 0;
  let squares = 0;
  let codeSearch = 0;
  let wordSquares = 0;
  /** Of the paragraph under way: its emphasis marks, brackets, backticks and letters. */
  let emphasis = 0;
  let brackets = 0;
  let backticks = 0;
  let letters = 0;
  /** The paragraph under way holds a table's rule, so each of its lines is a row. */
  let table = false;

  const endParagraph = () => {
    squares += emphasis * emphasis + brackets * brackets;
    codeSearch += backticks * letters;
    emphasis = 0;
    brackets = 0;
    backticks = 0;
    letters = 0;
    table = false;
  };
  const isOver = () =>
    marks > MAX_MARKS ||
    tableMarks > MAX_TABLE_MARKS ||
    wordSquares > MAX_WORD_SQUARES ||
    squares + emphasis * emphasis + brackets * brackets > MAX_SQUARES ||
    codeSearch + backticks * letters > MAX_CODE_SEARCH;

  for (let start = 0; start < text.length; ) {
    if (isOver()) return false;
    const found = text.indexOf('\n', start);
    const end = found === -1 ? text.length : found;

    // The line's quotes and lists, then where its words start.
    let at = start;
    let depth = 0;
    for (;;) {
      while (at < end && isSpace(text.charCodeAt(at))) at += 1;
      if (at >= end) break;
      const code = text.charCodeAt(at);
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
      depth += 1;
      at = after;
    }
    if (depth > MAX_LINE_DEPTH || (depth > 0 && at - start > MAX_LINE_INDENT)) return false;
    marks += depth;

    if (at >= end && depth === 0) {
      // A blank line ends a paragraph, wherever it stands.
      endParagraph();
      marks += BLANK_LINE;
      start = end + 1;
      continue;
    }
    marks += LINE;
    letters += end - start;

    const first = text.charCodeAt(at);
    // A fence's line (a block has two), a heading, an underline, a line that breaks.
    if (
      (first === 96 || first === 126) &&
      text.charCodeAt(at + 1) === first &&
      text.charCodeAt(at + 2) === first
    ) {
      marks += FRAMED / 2;
    } else if (first === 35 /* # */ || first === 61 /* = */ || first === 45 /* - */) marks += 1;
    if (isSpace(text.charCodeAt(end - 1)) || text.charCodeAt(end - 1) === 92 /* \ */) marks += 0.5;

    if (!table && TABLE_RULE.test(text.slice(start, Math.min(end, start + 2000)))) {
      table = true;
      marks += FRAMED / 2;
    }
    if (table) tableMarks += 1;

    let word = 0;
    /** The mark the run under way is of. */
    let run = 0;
    for (; at < end; at += 1) {
      const code = text.charCodeAt(at);
      if (isInk(code)) {
        word += 1;
        if (at + 1 >= end || !isInk(text.charCodeAt(at + 1))) {
          wordSquares += word * word;
          word = 0;
        }
      }
      switch (code) {
        case 95: // _
          // Between two letters it is part of a word, and neither opens nor closes anything.
          if (
            at > start &&
            at + 1 < end &&
            isWord(text.charCodeAt(at - 1)) &&
            isWord(text.charCodeAt(at + 1))
          ) {
            marks += 0.25;
            run = 0;
            continue;
          }
          if (run !== code) {
            marks += 1;
            emphasis += 1;
          }
          run = code;
          continue;
        case 42: // *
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
        case 0:
          // Drawn as a mark of its own, which is slow to lay out.
          marks += 0.1;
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
    start = end + 1;
  }
  endParagraph();
  return !isOver();
}

const MAX_TREE_DEPTH = 100;
/** Tags in a text, the closing ones too: at most this many, and so at most this deep. */
const MAX_TAGS = 800;
/**
 * What the tree costs to parse as HTML and to draw: its nodes and its tags, each with the
 * formatting tags before it, which the HTML parser may open again around it.
 */
const MAX_TREE_COST = 8000;

const TAG = /<(\/?)([a-z][a-z0-9-]*)(>?)/giu;
/** Tags the HTML parser opens again in the next block while they are left open. */
const FORMATTING = /^(?:b|big|code|em|font|i|s|small|strike|strong|tt|u)$/u;
/** Of these it keeps one open at most: the next one closes it. */
const LONE_FORMATTING = /^(?:a|nobr)$/u;
/** Of tags alike, with no attributes, it opens three again at most. */
const MAX_ALIKE = 3;

/** A node of the Markdown tree, as far as it is looked at here. */
interface TreeNode {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly TreeNode[];
  /** A table's columns. */
  readonly align?: readonly unknown[] | null;
}

/** Throws for a tree over the limits. A remark plugin, the last of them. */
export function limitTree() {
  return (tree: TreeNode): void => {
    let cost = 0;
    let tags = 0;
    let formatting = 0;
    const alike = new Map<string, number>();
    const spend = (amount: number) => {
      cost += amount;
      if (cost > MAX_TREE_COST) throw new Error('too much to draw');
    };
    const waiting: Array<readonly [node: TreeNode, depth: number]> = [[tree, 0]];
    for (;;) {
      const item = waiting.pop();
      if (item === undefined) return;
      const [node, depth] = item;
      if (depth > MAX_TREE_DEPTH) throw new Error('nested too deeply');
      spend(formatting + (node.type === 'code' || node.type === 'table' ? FRAMED : 1));
      // Every row is drawn with every column, however few cells it was written with.
      if (node.type === 'table') spend((node.align?.length ?? 0) * (node.children?.length ?? 0));
      if (node.type === 'html') {
        // Whatever looks like a tag counts as one, in a comment or an attribute too; a closing one
        // costs as an opening one does, and lowers nothing.
        for (const [, closes, named = '', bare] of (node.value ?? '').matchAll(TAG)) {
          tags += 1;
          if (tags > MAX_TAGS) throw new Error('too many tags');
          const name = named.toLowerCase();
          if (closes === '' && (FORMATTING.test(name) || LONE_FORMATTING.test(name))) {
            const most = LONE_FORMATTING.test(name) ? 1 : bare === '>' ? MAX_ALIKE : Infinity;
            const before = alike.get(name) ?? 0;
            alike.set(name, before + 1);
            if (before < most) formatting += 1;
          }
          spend(1 + formatting);
        }
      }
      // In the text's own order, so a tag is known to what comes after it.
      const children = node.children ?? [];
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (child !== undefined) waiting.push([child, depth + 1]);
      }
    }
  };
}
