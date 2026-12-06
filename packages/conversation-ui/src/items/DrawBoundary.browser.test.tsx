/**
 * What cannot be drawn never takes the pane with it: a text that nests too deeply is shown as it
 * was written, a view that fails leaves its item's plain text, and either is drawn again once there
 * is something else to draw.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { hostileMarkdown } from '../testing/markdownShapes.ts';
import { Markdown } from '../markdown/Markdown.tsx';
import { withinLimits } from '../markdown/limits.ts';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { assistantMessage, projectionOf, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import { DrawBoundary, PLAIN_TEXT_NOTE } from './DrawBoundary.tsx';

// React says what each boundary caught.
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const deep = `${'- '.repeat(1000)}the words`;

describe('a conversation with a text that nests too deeply', () => {
  it('shows that text as it was written, with a line that says so, and everything around it', async () => {
    const { container } = await render(
      <ConversationTimeline
        projection={projectionOf([
          userMessage('ask', 0, 'What is wrong?'),
          userMessage('deep', 1, deep),
          assistantMessage('after', 2, 'All **good** now.'),
        ])}
        status="live"
      />,
    );
    await frames();
    expect(container.textContent).toContain('What is wrong?');
    expect(container.querySelector('strong')?.textContent).toBe('good');
    const plain = container.querySelector('.cui-msg-plain');
    expect(plain?.textContent).toBe(`${PLAIN_TEXT_NOTE}${deep}`);
    expect(plain?.querySelector('li')).toBeNull();
  });

  it('formats it again once it is another text', async () => {
    const { container, rerender } = await render(<Markdown text={deep} />);
    expect(container.querySelector('.cui-msg-plain')).not.toBeNull();
    await rerender(<Markdown text="Some **words**" />);
    expect(container.querySelector('.cui-msg-plain')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('words');
  });

  it('draws every hostile text, or leaves it plain, in bounded time', async () => {
    let slowest = { ms: 0, what: '' };
    for (const [what, text] of Object.entries(hostileMarkdown(10_000))) {
      if (!withinLimits(text)) continue;
      const startedAt = performance.now();
      const { container, rerender } = await render(
        <div className="consola-conversation">
          <Markdown text={text} />
        </div>,
      );
      // Laid out too.
      expect(
        container.querySelector<HTMLElement>('.consola-conversation')?.offsetHeight,
        what,
      ).toBeDefined();
      const ms = performance.now() - startedAt;
      if (ms > slowest.ms) slowest = { ms, what };
      await rerender(null);
    }
    expect(slowest.ms, slowest.what).toBeLessThan(6000);
  });
});

function Breaks({ words }: { readonly words: string }) {
  const [first] = useState(words);
  if (words.includes('break')) throw new Error('This view is broken.');
  return <p>{`${first}: ${words}`}</p>;
}
const draw = (words: string) => (
  <div>
    <p>around it</p>
    <DrawBoundary fallback={<p>plain: {words}</p>} of={words}>
      <Breaks words={words} />
    </DrawBoundary>
  </div>
);

describe('a view that fails', () => {
  it('is its fallback, with everything around it, until there is something else to draw', async () => {
    const { container, rerender } = await render(draw('one'));
    expect(container.textContent).toBe('around itone: one');
    await rerender(draw('break'));
    expect(container.textContent).toBe('around itplain: break');
    await rerender(draw('two'));
    expect(container.textContent).toBe('around ittwo: two');
  });

  it('is its item’s plain text in a timeline, and nothing else of it goes', async () => {
    // A message whose attachments are not a list: its view fails as it maps them.
    const broken = {
      ...userMessage('broken', 1, 'The words of the broken one'),
      attachments: 7 as never,
    };
    const items = [
      userMessage('before', 0, 'Before it'),
      broken,
      assistantMessage('after', 2, 'After **it**'),
    ];
    const { container, rerender } = await render(
      <ConversationTimeline projection={projectionOf(items)} status="live" />,
    );
    await frames();
    expect(container.textContent).toContain('Before it');
    expect(container.querySelector('strong')?.textContent).toBe('it');
    expect(container.querySelector('.cui-msg-plain')?.textContent).toContain(
      'The words of the broken one',
    );
    await rerender(
      <ConversationTimeline
        projection={projectionOf([
          items[0] ?? broken,
          userMessage('broken', 1, 'The words, mended'),
          items[2] ?? broken,
        ])}
        status="live"
      />,
    );
    await frames();
    expect(container.querySelector('.cui-msg-plain')).toBeNull();
    expect(container.textContent).toContain('The words, mended');
  });
});
