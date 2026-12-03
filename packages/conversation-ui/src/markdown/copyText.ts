/**
 * What a message's copy button copies: its Markdown as it was written, as t3 copies it, when the
 * view draws all of it, and the text the view draws when it does not.
 *
 * The view draws all of a message whose tree holds plain Markdown alone (`isPlain`, an allowlist).
 * Anything else can hold text nobody sees (raw HTML of any kind, a definition, a link's title, a
 * fence's words the frame leaves out, a table's cells past its columns), so nothing of its source
 * is copied. The tree is the view's own, from the pipeline that draws it (`pipeline.ts`).
 */
import { composerFileLinksToPlainText } from '@consola/conversation-client/shared/composer-inline-tokens';
import type { Element, Root } from 'hast';
import ReactMarkdown from 'react-markdown';

import { codeLanguage } from '../code/languages.ts';
import { readInfo } from './fence.ts';
import { CLEAN, PARSE_HTML, REMARK_PLUGINS, REMARK_REHYPE_OPTIONS } from './pipeline.ts';
import { tableText } from './tableText.ts';

/** A node of the Markdown tree, as far as it is looked at here. */
interface MarkdownNode {
  readonly type: string;
  readonly children?: readonly MarkdownNode[];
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

/** Whether a code block's frame draws every word of its fence's first line. */
function drawsInfo({ lang, meta }: MarkdownNode): boolean {
  const language = lang ?? '';
  const words = meta ?? '';
  const { language: drawnLanguage, title } = readInfo(`${language} ${words}`);
  if (words === '') return title === null && (drawnLanguage ?? '') === language;
  // With a title drawn, the language is not: it may be no more than one that is known.
  return (
    title !== null &&
    codeLanguage(language) !== null &&
    [title, `title="${title}"`, `file="${title}"`, `filename="${title}"`].includes(words)
  );
}

/** Whether the view draws all a tree was written as: plain Markdown, and nothing else anywhere. */
function isPlain(node: MarkdownNode): boolean {
  if (!PLAIN_TYPES.has(node.type)) return false;
  if (node.type === 'link' && (node.title ?? '') !== '') return false;
  if (node.type === 'code' && !drawsInfo(node)) return false;
  if (node.type === 'table') {
    const columns = node.align?.length ?? 0;
    // A row's cells past the table's columns are not drawn.
    if (node.children?.some((row) => (row.children?.length ?? 0) > columns)) return false;
  }
  return node.children?.every(isPlain) ?? true;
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

/** Reads a text as the view does. Throws when the view could not read it either. */
function read(markdown: string): Read {
  const answer = { plain: false, drawn: '' };
  // A function of its options with no state: nothing of what it answers is drawn here.
  ReactMarkdown({
    children: markdown,
    remarkPlugins: [
      ...REMARK_PLUGINS,
      () => (tree: MarkdownNode) => {
        answer.plain = isPlain(tree);
      },
    ],
    remarkRehypeOptions: REMARK_REHYPE_OPTIONS,
    rehypePlugins: [
      PARSE_HTML,
      CLEAN,
      () => (tree: Root) => {
        answer.drawn = textOfTree(tree).trim();
      },
    ],
  });
  return answer;
}

/**
 * The text every copy of a message is made by, whoever wrote it (a person, an agent, an app, the
 * host) and wherever it stands (a bubble, an answer, a plan). In a message with the composer's
 * chips, a linked file reads as its name, as its chip does: first, so the text that is checked is
 * the text that is copied.
 */
export function messageCopyText(text: string, withChips: boolean): string {
  const source = withChips ? composerFileLinksToPlainText(text) : text;
  const asWritten = read(source);
  if (asWritten.plain) return source;
  return source === text ? asWritten.drawn : read(text).drawn;
}
