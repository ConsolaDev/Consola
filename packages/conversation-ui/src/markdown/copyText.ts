/**
 * What a message's copy button copies: the Markdown as it was written, as t3 copies it, less the
 * HTML comments the view never showed. They are found in the tree the view draws from
 * (`pipeline.ts`), never by reading the text a second way, and cut only where the source says
 * exactly that comment. A message whose HTML is more than bare tags and whole comments (an
 * attribute, which the view may drop, a script, a comment over a quote's lines or never closed)
 * is copied as the text the view draws instead.
 */
import { composerFileLinksToPlainText } from '@consola/conversation-client/shared/composer-inline-tokens';
import type { Element, Nodes, Root } from 'hast';
import ReactMarkdown from 'react-markdown';
import type { Options } from 'react-markdown';

import { CLEAN, PARSE_HTML, REMARK_PLUGINS, REMARK_REHYPE_OPTIONS } from './pipeline.ts';
import { tableText } from './tableText.ts';

interface Trees {
  /** Every piece of HTML in the text, as it was written. */
  readonly html: readonly string[];
  /** The text's tree, its HTML parsed. */
  readonly parsed: Root;
  /** The same, cleaned: what the view draws. */
  readonly cleaned: Root;
}

/** A text's trees, from the very pipeline that draws it. */
function treesOf(markdown: string): Trees | null {
  const html: string[] = [];
  let parsed: Root | undefined;
  let cleaned: Root | undefined;
  const keepHtml = () => (tree: Root) => collectHtml(tree, html);
  // Each is read before the next step: cleaning makes a tree of its own.
  const keepParsed = () => (tree: Root) => {
    parsed = tree;
  };
  const keepCleaned = () => (tree: Root) => {
    cleaned = structuredClone(tree);
  };
  const options: Options = {
    children: markdown,
    remarkPlugins: REMARK_PLUGINS,
    remarkRehypeOptions: REMARK_REHYPE_OPTIONS,
    rehypePlugins: [keepHtml, PARSE_HTML, keepParsed, CLEAN, keepCleaned],
  };
  // A function of its options with no state: nothing of what it answers is drawn here.
  ReactMarkdown(options);
  return parsed === undefined || cleaned === undefined ? null : { html, parsed, cleaned };
}

/** The HTML a tree still holds as text, before it is parsed. */
function collectHtml(node: Nodes, into: string[]): void {
  const raw = node as { readonly type: string; readonly value?: unknown };
  if (raw.type === 'raw' && typeof raw.value === 'string') into.push(raw.value);
  if ('children' in node) for (const child of node.children) collectHtml(child, into);
}

const BARE_TAG = /<\/?[a-z][a-z0-9-]*\s*\/?>/giu;

/** Whether HTML is bare tags and whole comments alone, so that nothing in it can go unseen. */
function isBare(html: string): boolean {
  let rest = '';
  let at = 0;
  for (;;) {
    const start = html.indexOf('<!--', at);
    if (start === -1) break;
    const end = html.indexOf('-->', start + 4);
    if (end === -1) return false;
    rest += html.slice(at, start);
    at = end + 3;
  }
  return !(rest + html.slice(at)).replaceAll(BARE_TAG, '').includes('<');
}

type Range = readonly [start: number, end: number];

/** Where the source holds what the view dropped, or null when the source does not say exactly. */
function droppedRanges(node: Nodes, markdown: string): readonly Range[] | null {
  if (node.type === 'comment') {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return null;
    return markdown.slice(start, end) === `<!--${node.value}-->` ? [[start, end]] : null;
  }
  if (node.type === 'element' && (node.tagName === 'script' || node.tagName === 'style')) {
    return null;
  }
  if (!('children' in node)) return [];
  const ranges: Range[] = [];
  for (const child of node.children) {
    const dropped = droppedRanges(child, markdown);
    if (dropped === null) return null;
    ranges.push(...dropped);
  }
  return ranges;
}

/** Elements that stand on lines of their own. */
const BLOCKS = new Set([
  ...['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'div', 'section'],
  ...['details', 'summary', 'hr', 'ul', 'ol', 'dl', 'dt', 'dd'],
]);

/** The text the view draws, block by block. */
function drawnText(node: Root | Element): string {
  let text = '';
  const newLine = () => {
    if (text !== '' && !text.endsWith('\n')) text += '\n';
  };
  for (const child of node.children) {
    if (child.type === 'text') text += child.value;
    if (child.type !== 'element') continue;
    if (child.tagName === 'br') text += '\n';
    else if (child.tagName === 'table') {
      newLine();
      text += `${tableText(child)}\n`;
    } else if (BLOCKS.has(child.tagName)) {
      newLine();
      text += drawnText(child);
      newLine();
    } else text += drawnText(child);
  }
  return text;
}

/** Markdown as it is copied: less what the view dropped. */
function copyText(markdown: string): string {
  const trees = treesOf(markdown);
  if (trees === null) return '';
  const dropped = trees.html.every(isBare) ? droppedRanges(trees.parsed, markdown) : null;
  if (dropped === null) return drawnText(trees.cleaned).trim();
  let kept = '';
  let at = 0;
  for (const [start, end] of dropped.toSorted((one, other) => one[0] - other[0])) {
    kept += markdown.slice(at, Math.max(at, start));
    at = Math.max(at, end);
  }
  return kept + markdown.slice(at);
}

/**
 * The text every copy of a message is made by, whoever wrote it (a person, an agent, an app, the
 * host) and wherever it stands (a bubble, an answer, a plan). In a message with the composer's
 * chips, a linked file reads as its name, as its chip does.
 */
export function messageCopyText(text: string, withChips: boolean): string {
  return copyText(withChips ? composerFileLinksToPlainText(text) : text);
}
