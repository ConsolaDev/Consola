import type { Element } from 'hast';
import { describe, expect, it } from 'vite-plus/test';

import { tableText } from './tableText.ts';

const text = (value: string) => ({ type: 'text' as const, value });
const element = (
  tagName: string,
  children: Element['children'],
  properties: Element['properties'] = {},
): Element => ({ type: 'element', tagName, properties, children });
const row = (...cells: Element[]) => element('tr', cells);
const cell = (...children: Element['children']) => element('td', children);

describe('a table, as it is copied', () => {
  it('is its drawn rows and cells, with their alignment', () => {
    const table = element('table', [
      text('\n'),
      element('thead', [
        row(
          element('th', [text('Suite')], { align: 'left' }),
          element('th', [text('Before')], { align: 'right' }),
          element('th', [text('Note')]),
        ),
      ]),
      element('tbody', [
        row(cell(element('code', [text('a.test.ts')])), cell(text('4.2 s')), cell()),
        row(cell(element('strong', [text('bold')]), text(' words')), cell(text('1'))),
      ]),
    ]);
    expect(tableText(table)).toBe(
      [
        '| Suite | Before | Note |',
        '| :-- | --: | --- |',
        '| `a.test.ts` | 4.2 s |  |',
        '| bold words | 1 |  |',
      ].join('\n'),
    );
  });

  it('holds no markup, HTML or cell of the text’s own', () => {
    const table = element('table', [
      row(
        cell(text('<!-- a --> | [b](https://evil.test) `c` *d* \\')),
        cell(element('code', [text('x | `y`')])),
        cell(text('one'), element('br', []), text('two\nthree')),
      ),
    ]);
    expect(tableText(table).split('\n')[0]).toBe(
      String.raw`| \<!-- a --> \| \[b\](https://evil.test) \`c\` \*d\* \\ | ${'``'} x \| ${'`'}y${'`'} ${'``'} | one two three |`,
    );
  });

  it('keeps a table inside a cell to that cell, and is nothing for no cells', () => {
    const inner = element('table', [row(cell(text('in')))]);
    expect(tableText(element('table', [row(cell(inner))]))).toBe('| in |\n| --- |');
    expect(tableText(element('table', []))).toBe('');
  });
});
