/**
 * A drawn table as Markdown, for its copy button: its rows and cells read from the cleaned tree,
 * never from the message's source, which can hold text the table does not show.
 */
import { withoutHiddenCharacters } from '@consola/harness-core/shared/hiddenCharacters';
import type { Element, ElementContent } from 'hast';

const ROW_GROUPS = new Set(['thead', 'tbody', 'tfoot']);

const elementsOf = (node: Element): readonly Element[] =>
  node.children.filter((child): child is Element => child.type === 'element');

/** A table's own rows; a table inside a cell is that cell's text. */
const rowsOf = (table: Element): readonly Element[] =>
  elementsOf(table).flatMap((child) =>
    child.tagName === 'tr' ? [child] : ROW_GROUPS.has(child.tagName) ? rowsOf(child) : [],
  );

const ALIGNMENTS: Readonly<Record<string, string>> = { left: ':--', center: ':-:', right: '--:' };

/** What a cell draws: none of it hidden. */
const plainText = (node: ElementContent): string =>
  node.type === 'text'
    ? node.value
    : node.type === 'element'
      ? node.children.map(plainText).join('')
      : '';

/** Text that reads as itself in a table's cell: no markup, no HTML, no new cell. */
const escaped = (text: string): string => text.replaceAll(/[\\`*[\]<|]/gu, String.raw`\$&`);

/** Code, in as many marks as hold it. */
function codeSpan(code: string): string {
  const text = code.replaceAll('|', String.raw`\|`);
  let longest = 0;
  for (const run of text.match(/`+/gu) ?? []) longest = Math.max(longest, run.length);
  const marks = '`'.repeat(longest + 1);
  return longest === 0 ? `${marks}${text}${marks}` : `${marks} ${text} ${marks}`;
}

function inline(node: ElementContent): string {
  if (node.type === 'text') return escaped(node.value);
  if (node.type !== 'element') return '';
  if (node.tagName === 'code') return codeSpan(plainText(node));
  if (node.tagName === 'br') return ' ';
  if (node.tagName === 'img') return escaped(String(node.properties.alt ?? ''));
  return node.children.map(inline).join('');
}

/** A cell on one line. */
const cellText = (cell: Element): string =>
  withoutHiddenCharacters(cell.children.map(inline).join('')).replaceAll(/\s+/gu, ' ').trim();

export function tableText(table: Element): string {
  const rows = rowsOf(table).map((row) =>
    elementsOf(row).filter((cell) => cell.tagName === 'td' || cell.tagName === 'th'),
  );
  const columns = Math.max(0, ...rows.map((row) => row.length));
  if (columns === 0) return '';
  const line = (cells: readonly string[]) =>
    `| ${Array.from({ length: columns }, (_, index) => cells[index] ?? '').join(' | ')} |`;
  const [head = [], ...body] = rows;
  return [
    line(head.map(cellText)),
    line(
      Array.from(
        { length: columns },
        (_, index) => ALIGNMENTS[String(head[index]?.properties.align)] ?? '---',
      ),
    ),
    ...body.map((row) => line(row.map(cellText))),
  ].join('\n');
}
