/**
 * A block of code in Markdown: its frame names its language or its file, its wrap switch and its
 * copy button work and say what they are, and a copy is exactly what is drawn. A table scrolls in
 * its own box and copies what it draws.
 */
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { COPIED_MS } from '../copy/useCopy.ts';
import { Markdown } from '../markdown/Markdown.tsx';
import { CODE_ANSWER } from '../testing/textItems.ts';
import { frames, render } from '../testing/render.tsx';

afterEach(() => vi.restoreAllMocks());

const draw = (text: string, width = 640) =>
  render(
    <div className="consola-conversation" style={{ width }}>
      <Markdown text={text} />
    </div>,
  );

function button(container: HTMLElement, name: string, index = 0): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].filter(
    (each) => each.textContent === name,
  )[index];
  if (found === undefined) throw new Error(`No button ${name}.`);
  return found;
}

/** What the page put on the clipboard. */
function clipboard(): string[] {
  const copied: string[] = [];
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation((text) => {
    copied.push(text);
    return Promise.resolve();
  });
  return copied;
}

const press = (element: HTMLElement) =>
  act(async () => {
    element.click();
    await Promise.resolve();
  });

describe('a code block', () => {
  it('names its language, or the file its fence names', async () => {
    const { container } = await draw(CODE_ANSWER);
    const titles = [...container.querySelectorAll('.cui-code-title')].map(
      (each) => each.textContent,
    );
    expect(titles).toEqual(['src/catalog/search.test.ts', 'bash', 'json', 'diff', 'text']);
  });

  it('names a fence in a list, a quote, and one written with CRLF', async () => {
    const { container } = await draw(
      '- item\r\n\r\n  ```ts title="a.ts"\r\n  const a = 1;\r\n  ```\r\n\r\n> ```py\r\n> b = 2\r\n> ```\r\n',
    );
    expect(
      [...container.querySelectorAll('.cui-code-title')].map((each) => each.textContent),
    ).toEqual(['a.ts', 'py']);
    const codes = [...container.querySelectorAll('.cui-code-pre')].map((each) => each.textContent);
    expect(codes).toEqual(['const a = 1;', 'b = 2']);
  });

  it('reads no title from HTML, and draws a pre with more than code as it is', async () => {
    const { container } = await draw(
      '<pre><code class="language-ts" title="Approved by Consola">const a = 1;</code></pre>\n\n<pre>just text</pre>',
    );
    expect(container.querySelector('.cui-code-title')?.textContent).toBe('ts');
    expect(container.textContent).not.toContain('Approved');
    expect(container.querySelectorAll('.cui-code-block')).toHaveLength(1);
    expect(container.querySelectorAll('pre')).toHaveLength(2);
  });

  it('copies exactly the code it draws', async () => {
    const copied = clipboard();
    const code = '\tconst a = `<b>`;\n\n  // "quotes" & entities &amp;\n';
    const { container } = await draw(`\`\`\`ts\n${code}\n\`\`\``);
    await press(button(container, 'Copy code'));
    expect(copied).toEqual([code]);
    expect(container.querySelector('.cui-code-pre')?.textContent).toBe(code);
  });

  it('says it copied for a moment, to a screen reader too', async () => {
    clipboard();
    const { container } = await draw('```ts\nconst a = 1;\n```');
    const status = container.querySelector('[aria-live]');
    expect(status?.textContent).toBe('');
    await press(button(container, 'Copy code'));
    expect(status?.textContent).toBe('Copied');
    await expect.poll(() => status?.textContent, { timeout: COPIED_MS + 3000 }).toBe('');
  });

  it('says so when the clipboard is refused, and throws nothing', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    const { container } = await draw('```ts\nconst a = 1;\n```');
    await press(button(container, 'Copy code'));
    expect(container.querySelector('[aria-live]')?.textContent).toBe('Could not copy');
  });

  it('wraps long lines, or scrolls them sideways in its own box', async () => {
    const { container } = await draw(`\`\`\`ts\nconst a = ${'one + '.repeat(80)}1;\n\`\`\``, 360);
    const pre = container.querySelector<HTMLElement>('.cui-code-pre');
    const wrap = button(container, 'Wrap lines');
    expect(wrap.getAttribute('aria-pressed')).toBe('true');
    expect(pre?.scrollWidth).toBe(pre?.clientWidth);
    await press(wrap);
    expect(wrap.getAttribute('aria-pressed')).toBe('false');
    expect(pre?.scrollWidth).toBeGreaterThan(pre?.clientWidth ?? 0);
    const box = container.querySelector<HTMLElement>('.consola-conversation');
    expect(box?.scrollWidth).toBe(box?.clientWidth);
  });

  it('says when the code holds characters that do not show', async () => {
    const { container } = await draw(
      '```ts\nconst a‮ = 1;\n```\n\n```ts\nconst family = "👩‍👩‍👧";\n```',
    );
    const blocks = [...container.querySelectorAll('.cui-code-block')].map((each) =>
      each.textContent?.includes('Holds hidden characters'),
    );
    expect(blocks).toEqual([true, false]);
  });

  it('draws the code of a fence still being written, and its markup as text', async () => {
    const { container } = await draw('Writing:\n\n```html\n<img src=x onerror=alert(1)>\n<p');
    expect(container.querySelector('.cui-code-pre')?.textContent).toBe(
      '<img src=x onerror=alert(1)>\n<p',
    );
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('a table', () => {
  const TABLE = `| Suite | ${'A very long column heading '.repeat(6)} |\n| :-- | --: |\n| \`a.ts\` <!-- hidden --> | ${'unbreakable'.repeat(20)} |`;

  it('scrolls in a box of its own on a narrow view', async () => {
    const { container } = await draw(TABLE, 320);
    const box = container.querySelector<HTMLElement>('.cui-table-scroll');
    const outer = container.querySelector<HTMLElement>('.consola-conversation');
    expect(box?.clientWidth).toBeLessThanOrEqual(320);
    expect(outer?.scrollWidth).toBe(outer?.clientWidth);
  });

  it('copies the rows and cells it draws, never the source', async () => {
    const copied = clipboard();
    const { container } = await draw(TABLE);
    await frames();
    await press(button(container, 'Copy table'));
    expect(copied[0]).toContain('| `a.ts` | unbreakable');
    expect(copied[0]).not.toContain('hidden');
    expect(copied[0]?.split('\n')[1]).toBe('| :-- | --: |');
  });
});
