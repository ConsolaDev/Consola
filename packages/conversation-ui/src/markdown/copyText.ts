/**
 * What a message's copy button copies: its Markdown as it was written, as t3 copies it, when the
 * view draws all of it, and the text the view draws when it does not.
 *
 * The view draws all of a message whose tree holds plain Markdown alone (`isPlain`, an allowlist).
 * Anything else can hold text nobody sees (raw HTML of any kind, a definition, a link with no
 * words, a fence's words past its language, a table's cells past its columns), so nothing of its
 * source is copied. The tree is the view's own, from the pipeline that draws it (`pipeline.ts`).
 */
import { composerFileLinksToPlainText } from '@consola/conversation-client/shared/composer-inline-tokens';
import {
  holdsHiddenCharacters,
  withoutHiddenCharacters,
} from '@consola/harness-core/shared/hiddenCharacters';
import type { Element, Root } from 'hast';

import { infoOf } from './fence.ts';
import type { Placed } from './fence.ts';
import { webAddress } from './imagePolicy.ts';
import { readMarkdown } from './pipeline.ts';
import { tableText } from './tableText.ts';

/** A node of the Markdown tree, as far as it is looked at here. */
interface MarkdownNode extends Placed {
  readonly type: string;
  readonly children?: readonly MarkdownNode[];
  readonly value?: string;
  readonly url?: string;
  readonly title?: string | null;
  readonly lang?: string | null;
  readonly meta?: string | null;
  readonly align?: readonly unknown[] | null;
}

const PLAIN_TYPES = new Set([
  ...['root', 'paragraph', 'text', 'emphasis', 'strong', 'delete', 'inlineCode', 'code', 'heading'],
  ...['list', 'listItem', 'blockquote', 'thematicBreak', 'break', 'table', 'tableRow', 'tableCell'],
  'link',
]);

/** A fence's first line that says its language in one word, and nothing else. */
const ONE_WORD = /^[ \t]*(?:[A-Za-z0-9+#._-]{1,32})?[ \t]*$/u;
const NOT_SEEN = /[\s\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/gu;

const wordsOf = (node: MarkdownNode): string =>
  node.value ?? node.children?.map(wordsOf).join('') ?? '';

/**
 * Whether the view draws a link's words, and its address as a live link. A web address's path and
 * query are then copied without being drawn: that is what copying a link is, and its host is drawn
 * beside it (a decision, `AGENTS.md`). An email is plain only as itself: its words are its address.
 */
function isPlainLink(node: MarkdownNode): boolean {
  if ((node.title ?? '') !== '') return false;
  const url = node.url ?? '';
  const words = wordsOf(node);
  if (webAddress(url) === null) return url === `mailto:${words}` && !url.includes('?');
  return words.replaceAll(NOT_SEEN, '') !== '';
}

/**
 * Whether the view draws all a code block was written with: an indented block, or a fence whose
 * first line says one word at most. Anything that cannot be confirmed is not.
 */
function isPlainCode(node: MarkdownNode, source: string): boolean {
  const language = node.lang ?? '';
  if ((node.meta ?? '') !== '' || !ONE_WORD.test(language)) return false;
  const start = node.position?.start.offset;
  if (start === undefined) return false;
  const info = infoOf(node, source);
  if (info !== null) return ONE_WORD.test(info) && info.trim() === language;
  return language === '' && !/^[ \t]*(?:`{3}|~{3})/u.test(source.slice(start, start + 200));
}

/** Whether the view draws all a tree was written as: plain Markdown, and nothing else anywhere. */
function isPlain(node: MarkdownNode, source: string): boolean {
  if (!PLAIN_TYPES.has(node.type)) return false;
  if (node.type === 'link' && !isPlainLink(node)) return false;
  if (node.type === 'code' && !isPlainCode(node, source)) return false;
  if (node.type === 'table') {
    const columns = node.align?.length ?? 0;
    // A row's cells past the table's columns are not drawn.
    if (node.children?.some((row) => (row.children?.length ?? 0) > columns)) return false;
  }
  return node.children?.every((child) => isPlain(child, source)) ?? true;
}

/** Elements that stand on lines of their own. */
const BLOCKS = new Set([
  ...['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'div', 'section'],
  ...['details', 'summary', 'hr', 'ul', 'ol', 'dl', 'dt', 'dd'],
]);

/** The text a cleaned tree draws, block by block. */
function textOfTree(node: Root | Element): string {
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
      text += textOfTree(child);
      newLine();
    } else text += textOfTree(child);
  }
  return text;
}

interface Read {
  readonly plain: boolean;
  /** The text the view draws for it. */
  readonly drawn: string;
}

/** Reads a text as the view does. A text it draws as plain text is all of it drawn, as it is. */
function read(markdown: string): Read {
  const answer = { plain: false, drawn: '' };
  const elements = readMarkdown(markdown, {
    remarkPlugins: [
      () => (tree: MarkdownNode) => {
        answer.plain = isPlain(tree, markdown);
      },
    ],
    rehypePlugins: [
      () => (tree: Root) => {
        answer.drawn = textOfTree(tree).trim();
      },
    ],
  });
  return elements === null ? { plain: true, drawn: markdown } : answer;
}

/**
 * The text every copy of a message is made by, whoever wrote it (a person, an agent, an app, the
 * host) and wherever it stands (a bubble, an answer, a plan). In a message with the composer's
 * chips, a linked file reads as its name, as its chip does: first, so the text that is checked is
 * the text that is copied. A text that holds characters that do not show is copied without them,
 * as it is drawn (a code block's own copy keeps its text exact, and warns).
 */
export function messageCopyText(text: string, withChips: boolean): string {
  const source = withChips ? composerFileLinksToPlainText(text) : text;
  const asWritten = read(source);
  if (asWritten.plain && !holdsHiddenCharacters(source)) return source;
  return withoutHiddenCharacters(source === text ? asWritten.drawn : read(text).drawn);
}
