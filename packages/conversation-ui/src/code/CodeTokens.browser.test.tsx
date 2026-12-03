/**
 * Code drawn in a real page: plain at once and coloured once its language came, its text exact
 * and its size the same throughout, in colours that follow the page's light or dark theme, and
 * carried on without drawing its old lines again as it grows. Markup in it stays text.
 */
import { describe, expect, it } from 'vite-plus/test';

import { frames, render } from '../testing/render.tsx';
import { CodeTokens } from './CodeTokens.tsx';

const Block = ({ code, language }: { readonly code: string; readonly language?: string }) => (
  <div className="consola-conversation">
    <pre className="cui-pre">
      <CodeTokens code={code} language={language} />
    </pre>
  </div>
);

const preOf = (container: HTMLElement) => {
  const pre = container.querySelector('pre');
  if (pre === null) throw new Error('No code was drawn.');
  return pre;
};

async function coloured(container: HTMLElement, kind: string): Promise<HTMLElement> {
  await expect
    .poll(() => container.querySelector(`.cui-code-${kind}`), { timeout: 30_000 })
    .not.toBeNull();
  const element = container.querySelector<HTMLElement>(`.cui-code-${kind}`);
  if (element === null) throw new Error(`No ${kind} was drawn.`);
  return element;
}

const CODE =
  "import { clock } from './clock';\r\n\r\n// moves the clock\nawait clock.advance(1);\n";

describe('code in colour', () => {
  it('is plain at once, then coloured, its text and its size the same', async () => {
    const { container } = await render(<Block code={CODE} language="ts" />);
    const pre = preOf(container);
    expect(pre.textContent).toBe(CODE);
    const size = () => [pre.offsetWidth, pre.offsetHeight, pre.scrollWidth];
    const before = size();
    const keyword = await coloured(container, 'keyword');
    expect(keyword.textContent).toContain('import');
    expect(container.querySelector('.cui-code-comment')?.textContent).toBe('// moves the clock\n');
    expect(pre.textContent).toBe(CODE);
    expect(size()).toEqual(before);
  });

  it('has its colours at once when it is drawn again', async () => {
    const first = await render(<Block code={CODE} language="typescript" />);
    await coloured(first.container, 'keyword');
    const again = await render(<Block code={CODE} language="typescript" />);
    expect(again.container.querySelector('.cui-code-keyword')).not.toBeNull();
  });

  it('follows the page’s theme through its colours alone', async () => {
    const light = await render(<Block code={CODE} language="ts" />);
    const dark = await render(<Block code={CODE} language="ts" />, { appearance: 'dark' });
    const colourOf = async (container: HTMLElement) =>
      getComputedStyle(await coloured(container, 'keyword')).color;
    expect(await colourOf(light.container)).not.toBe(await colourOf(dark.container));
    // The same markup: the theme changes nothing that is drawn.
    expect(preOf(light.container).innerHTML).toBe(preOf(dark.container).innerHTML);
  });

  it('stays plain for a language it does not know, or none', async () => {
    for (const language of ['brainfuck', undefined]) {
      const { container } = await render(
        language === undefined ? <Block code={CODE} /> : <Block code={CODE} language={language} />,
      );
      await frames(10);
      expect(preOf(container).textContent).toBe(CODE);
      expect(preOf(container).children).toHaveLength(0);
    }
  });

  it('draws markup in it as text', async () => {
    const hostile = '<img src=x onerror="globalThis.__pwned = 1"><script>1</script>\n';
    const { container } = await render(<Block code={hostile} language="html" />);
    await coloured(container, 'tag');
    const pre = preOf(container);
    expect(pre.textContent).toBe(hostile);
    expect(pre.querySelector('img, script')).toBeNull();
  });

  it('keeps the lines it drew as it grows, and never loses a letter', async () => {
    const whole = Array.from({ length: 30 }, (_, index) => `const value${index} = ${index};`).join(
      '\n',
    );
    const { container, rerender } = await render(
      <Block code={whole.slice(0, 40)} language="typescript" />,
    );
    const first = await coloured(container, 'keyword');
    for (let end = 60; end < whole.length; end += 45) {
      await rerender(<Block code={whole.slice(0, end)} language="typescript" />);
      expect(preOf(container).textContent).toBe(whole.slice(0, end));
    }
    await rerender(<Block code={whole} language="typescript" />);
    expect(preOf(container).textContent).toBe(whole);
    await expect
      .poll(() => container.querySelectorAll('.cui-code-keyword').length, { timeout: 30_000 })
      .toBe(30);
    expect(container.querySelector('.cui-code-keyword')).toBe(first);
  });

  it('starts again for another text in the same place', async () => {
    const { container, rerender } = await render(<Block code="const a = 1;" language="ts" />);
    await coloured(container, 'keyword');
    await rerender(<Block code={'{"a": true}'} language="json" />);
    expect(preOf(container).textContent).toBe('{"a": true}');
    await coloured(container, 'property');
    expect(preOf(container).textContent).toBe('{"a": true}');
    expect(container.querySelector('.cui-code-keyword')).toBeNull();
  });

  it('draws a very long text whole, its start alone in colour', async () => {
    const long = 'const a = 1;\n'.repeat(4000);
    const { container } = await render(<Block code={long} language="ts" />);
    await coloured(container, 'keyword');
    expect(preOf(container).textContent).toBe(long);
    await expect
      .poll(() => container.querySelectorAll('.cui-code-keyword').length, { timeout: 30_000 })
      .toBeGreaterThan(1500);
    expect(container.querySelectorAll('.cui-code-keyword').length).toBeLessThan(1600);
  });
});
