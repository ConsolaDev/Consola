/**
 * Messages, plans, to-do lists and the lines between them, drawn in a real page: a long message
 * folds, each has its time and its copy button, an answer's are the list's to leave out, and what
 * was stopped says so.
 */
import { act } from 'react';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { page } from 'vite-plus/test/browser';

import {
  assistantMessage,
  ITEM_FIXTURES,
  itemBase,
  projectionOf,
  userMessage,
} from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import { LONG_MESSAGE, TEXT_ITEMS } from '../testing/textItems.ts';
import {
  answer,
  checkpoint,
  command,
  prompt,
  run,
  RUN_1,
  RUN_2,
  threadOf,
} from '../testing/turns.ts';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { FOLD_FROM_PX, ShowMessageMetaContext } from './messageParts.tsx';
import { AssistantMessageView } from './messages.tsx';
import { TurnItemView } from './TurnItemView.tsx';

afterEach(() => vi.restoreAllMocks());

const draw = (item: OrchestrationV2TurnItem) =>
  render(
    <div className="consola-conversation" style={{ width: 640 }}>
      <TurnItemView item={item} />
    </div>,
  );

function button(container: HTMLElement, name: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((each) => each.textContent === name);
}

function pressed(container: HTMLElement, name: string): Promise<void> {
  const found = button(container, name);
  if (found === undefined) throw new Error(`No button ${name}.`);
  return act(async () => {
    found.click();
    await Promise.resolve();
  });
}

function clipboard(): string[] {
  const copied: string[] = [];
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation((text) => {
    copied.push(text);
    return Promise.resolve();
  });
  return copied;
}

describe("a person's message", () => {
  it('folds when it is long, and opens and folds on its button', async () => {
    const { container } = await draw(userMessage('long', 0, LONG_MESSAGE));
    const body = container.querySelector<HTMLElement>('.cui-msg-fold-body');
    const folded = body?.offsetHeight ?? 0;
    expect(folded).toBeLessThan(FOLD_FROM_PX);
    expect(button(container, 'Show more')?.getAttribute('aria-expanded')).toBe('false');
    await pressed(container, 'Show more');
    expect(body?.offsetHeight).toBeGreaterThan(FOLD_FROM_PX);
    expect(button(container, 'Show less')?.getAttribute('aria-expanded')).toBe('true');
    await pressed(container, 'Show less');
    expect(body?.offsetHeight).toBe(folded);
  });

  it('opens when the keyboard goes to what its fold hides', async () => {
    const { container } = await draw(userMessage('long', 0, LONG_MESSAGE));
    await act(async () => container.querySelector('a')?.focus());
    expect(button(container, 'Show less')).toBeDefined();
  });

  it('is whole when it is short', async () => {
    const { container } = await draw(userMessage('short', 0, 'Fix the test'));
    expect(button(container, 'Show more')).toBeUndefined();
  });

  it('copies what was typed, a linked file by its name, and says when it was sent', async () => {
    const copied = clipboard();
    const { container } = await draw(
      userMessage('copy', 0, 'Fix *this* in [search.ts](src/catalog/search.ts) now'),
    );
    await pressed(container, 'Copy message');
    expect(copied).toEqual(['Fix *this* in search.ts now']);
    const time = container.querySelector('time');
    expect(time?.dateTime).toBe('2026-11-28T10:00:00.000Z');
    expect(time?.textContent).toMatch(/\d/);
    expect(time?.title).toContain('2026');
  });

  it('keeps its line out of sight until the pointer or the keyboard is on it', async () => {
    const { container } = await draw(userMessage('hover', 0, 'Fix the test'));
    const meta = container.querySelector<HTMLElement>('.cui-msg-meta');
    if (meta === null) throw new Error('No line.');
    const height = container.querySelector<HTMLElement>('.cui-item')?.offsetHeight;
    expect(getComputedStyle(meta).opacity).toBe('0');
    await act(async () => button(container, 'Copy message')?.focus());
    await expect.poll(() => getComputedStyle(meta).opacity).toBe('1');
    expect(container.querySelector<HTMLElement>('.cui-item')?.offsetHeight).toBe(height);
  });
});

describe("an agent's answer", () => {
  const answer = assistantMessage('answer', 0, 'Some **words**.\n\n- one\n');

  it('copies its Markdown, and says when it ended', async () => {
    const copied = clipboard();
    const { container } = await draw(answer);
    await pressed(container, 'Copy message');
    expect(copied).toEqual(['Some **words**.\n\n- one\n']);
    expect(container.querySelector('time')?.dateTime).toBe('2026-11-28T10:00:00.000Z');
  });

  it('draws its line only where the list says so', async () => {
    const left = await render(
      <ShowMessageMetaContext.Provider value={false}>
        <TurnItemView item={answer} />
      </ShowMessageMetaContext.Provider>,
    );
    expect(left.container.querySelector('.cui-msg-meta')).toBeNull();
    const asked = await render(
      <ShowMessageMetaContext.Provider value={false}>
        <AssistantMessageView item={answer} showMeta />
      </ShowMessageMetaContext.Provider>,
    );
    expect(asked.container.querySelector('.cui-msg-meta')).not.toBeNull();
  });

  it('has no line while it is written, and fades in only what comes after', async () => {
    const first = assistantMessage('writing', 0, 'One', true);
    const { container, rerender } = await render(<TurnItemView item={first} />);
    expect(container.querySelector('.cui-msg-meta')).toBeNull();
    expect(container.querySelector('[role="status"][aria-label="Writing"]')).not.toBeNull();
    expect(container.querySelector('[data-streaming]')).toBeNull();
    await rerender(<TurnItemView item={{ ...first, text: 'One\n\nTwo' }} />);
    expect(container.querySelector('[data-streaming]')).not.toBeNull();
  });

  it('says when it was stopped, with or without its line', async () => {
    const stopped: OrchestrationV2TurnItem = { ...answer, status: 'interrupted' };
    const { container } = await render(
      <ShowMessageMetaContext.Provider value={false}>
        <TurnItemView item={stopped} />
      </ShowMessageMetaContext.Provider>,
    );
    expect(container.querySelector('.cui-msg-ended')?.textContent).toBe('Stopped');
  });
});

describe('a proposed plan', () => {
  const plan = TEXT_ITEMS.find((item) => item.type === 'proposed_plan');

  it('is a card with its title, folded when long, and copies whole', async () => {
    if (plan === undefined) throw new Error('No plan.');
    const copied = clipboard();
    const { container } = await draw(plan);
    expect(container.querySelector('.cui-msg-plan-header')?.textContent).toContain(
      'Move the catalog to the test clock',
    );
    expect(container.querySelector('h1')).toBeNull();
    await pressed(container, 'Show the whole plan');
    expect(button(container, 'Fold the plan')).toBeDefined();
    await pressed(container, 'Copy plan');
    expect(copied[0]).toMatch(/^# Move the catalog to the test clock\n/);
    expect(copied[0]).toContain('## Step 5');
  });

  it('is named a plan when it has no title', async () => {
    const { container } = await draw(ITEM_FIXTURES.proposed_plan);
    expect(container.textContent).toContain('Proposed plan');
    expect(button(container, 'Show the whole plan')).toBeUndefined();
  });
});

describe('a to-do list', () => {
  it('says how long a step took, where that is known', async () => {
    const { container } = await draw({
      ...ITEM_FIXTURES.todo_list,
      steps: [{ id: 'step-1', text: 'Find it', status: 'completed', durationMs: 125_000 }],
    });
    expect(container.querySelector('.cui-step')?.textContent).toContain('2m 5s');
  });

  it('says where each step stands, to a screen reader too', async () => {
    const { container } = await draw(ITEM_FIXTURES.todo_list);
    expect(container.textContent).toContain('1 of 3 done');
    const marks = [...container.querySelectorAll('[role="img"]')].map((each) =>
      each.getAttribute('aria-label'),
    );
    expect(marks).toEqual(['Done', 'In progress', 'To do']);
  });
});

describe('the lines between messages', () => {
  it('draws every sample, with no row wider than the view', async () => {
    for (const item of TEXT_ITEMS) {
      const { container } = await render(
        <div className="consola-conversation" style={{ width: 360 }}>
          {/* As a row of the list holds it: a block with a gutter, never a flex item. */}
          <div style={{ padding: '8px 16px' }}>
            <TurnItemView item={item} />
          </div>
        </div>,
      );
      await frames(1);
      const box = container.querySelector<HTMLElement>('.consola-conversation');
      const right = box?.getBoundingClientRect().right ?? 0;
      const past = [...(box?.querySelectorAll('*') ?? [])]
        .filter((each) => each.getBoundingClientRect().right > right + 1)
        .filter((each) => each.closest('.cui-table-scroll, .cui-code-pre') === null)
        .map((each) => `${each.tagName}.${each.getAttribute('class') ?? ''}: ${each.textContent}`);
      expect(past, item.id).toEqual([]);
      expect(box?.scrollWidth, item.id).toBe(box?.clientWidth);
    }
  });

  it('says a compaction’s tokens, and when one failed', async () => {
    const done = await draw({
      ...itemBase('compacted', 0),
      type: 'compaction',
      driver: null,
      beforeTokenCount: 184_000,
      afterTokenCount: 31_000,
    });
    expect(done.container.querySelector('.cui-msg-divider')?.textContent).toBe(
      'Context compacted 184K → 31K tokens',
    );
    const failed = await draw({
      ...itemBase('failed', 0, 'failed'),
      type: 'compaction',
      driver: null,
    });
    expect(failed.container.querySelector('[data-tone="danger"]')?.textContent).toBe(
      'Context compaction failed',
    );
  });

  it('says which way a fork went', async () => {
    const into = await draw(ITEM_FIXTURES.fork);
    expect(into.container.textContent).toBe('Forked into another conversation');
    const from = await draw({
      ...ITEM_FIXTURES.fork,
      targetThreadId: ITEM_FIXTURES.fork.threadId,
    });
    expect(from.container.textContent).toBe('Forked from another conversation');
  });

  it('draws a notification as a line that opens to its detail, with its time as any line has', async () => {
    const { container } = await draw(ITEM_FIXTURES.notification);
    const line = container.querySelector<HTMLButtonElement>('button.cui-log-line');
    expect(line?.textContent).toContain('The catalog-portal build finished· finished');
    expect(line?.getAttribute('aria-expanded')).toBe('false');
    expect(line?.querySelector('time')?.dateTime).toBe('2026-11-28T10:00:00.000Z');
    await act(async () => line?.click());
    expect(container.querySelector('.cui-log-prose')?.textContent).toContain(
      'All 42 checks passed.',
    );
  });

  it('says a time the same way on a line and under a message', async () => {
    const line = await draw(ITEM_FIXTURES.notification);
    const message = await draw(assistantMessage('answer', 0, 'Done.'));
    const [first, second] = [line, message].map(({ container }) => container.querySelector('time'));
    expect(first?.textContent).toBe(second?.textContent);
    expect(first?.title).toBe(second?.title);
  });
});

describe("a message's line", () => {
  /** Two turns that are over, each with its answer. */
  const turns = (...between: OrchestrationV2TurnItem[]) => (
    <ConversationTimeline
      projection={threadOf(
        [
          prompt('ask', 'Fix it, and say what was wrong with the search.'),
          answer('end', 'Fixed.', { at: 5 }),
          ...between,
          prompt('next', 'Thanks.', { run: RUN_2, at: 10 }),
          answer('late', 'Any time.', { run: RUN_2, at: 12 }),
        ],
        [
          run(RUN_1, 'completed', { from: 0, to: 6 }),
          run(RUN_2, 'completed', { ordinal: 2, from: 10, to: 13 }),
        ],
      )}
      status="live"
    />
  );
  const rowOf = (container: HTMLElement, words: string) => {
    const row = [...container.querySelectorAll<HTMLElement>('.cui-timeline-row')].find((each) =>
      each.textContent?.includes(words),
    );
    if (row === undefined) throw new Error(`No row says ${words}.`);
    return row;
  };
  const box = (element: Element) => element.getBoundingClientRect();

  it('takes no room: the gap under a message is the same with it and without', async () => {
    const { container } = await render(turns());
    await frames();
    const asked = rowOf(container, 'Fix it').querySelector('.cui-user-message');
    const said = rowOf(container, 'Fixed.').querySelector('.cui-markdown');
    const next = rowOf(container, 'Thanks.').querySelector('.cui-user-message');
    if (asked === null || said === null || next === null) throw new Error('Nothing drawn.');
    expect(rowOf(container, 'Fixed.').querySelector('.cui-msg-meta')).not.toBeNull();
    expect(box(next).top - box(said).bottom).toBeCloseTo(16, 0);
    expect(box(rowOf(container, 'Fix it')).height).toBeCloseTo(box(asked).height + 16, 0);
  });

  it('moves nothing, covers nothing, and can be pressed and reached by the keyboard', async () => {
    for (const width of [780, 360]) {
      await page.viewport(width, 700);
      for (const between of [
        [],
        [command('a', 'ls', { at: 6 })],
        [checkpoint('changed', ['a.ts'])],
      ]) {
        const { container, rerender } = await render(turns(...between), { height: 600 });
        await frames();
        const tops = () =>
          [...container.querySelectorAll('.cui-timeline-row')].map((row) => box(row).top);
        const before = tops();
        for (const words of ['Fix it', 'Fixed.', 'Any time.']) {
          const what = `${words} at ${width}`;
          const row = rowOf(container, words);
          const meta = row.querySelector<HTMLElement>('.cui-msg-meta');
          const button = row.querySelector<HTMLButtonElement>('.cui-msg-meta button');
          if (meta === null || button === null) throw new Error(`No line: ${what}.`);
          await act(async () => button.focus({ preventScroll: true }));
          await expect.poll(() => getComputedStyle(meta).opacity).toBe('1');
          expect(tops(), what).toEqual(before);
          // Its own middle is what a press there reaches.
          const at = box(button);
          const pressed = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
          expect(button.contains(pressed), what).toBe(true);
          // It is over no text, and over no other row's bubble or button.
          for (const other of container.querySelectorAll(
            '.cui-markdown, .cui-user-message, .cui-log-line, .cui-log-turn-button',
          )) {
            const area = box(other);
            const line = box(meta);
            const apart =
              line.right <= area.left + 0.5 ||
              line.left >= area.right - 0.5 ||
              line.bottom <= area.top + 0.5 ||
              line.top >= area.bottom - 0.5;
            expect(apart, `${what}, over ${other.className}: ${other.textContent}`).toBe(true);
          }
          await act(async () => button.blur());
        }
        const list = container.querySelector('.cui-timeline');
        expect(list?.scrollWidth).toBe(list?.clientWidth);
        await rerender(null);
        // The next one is drawn in its place, at the top of the page.
        container.remove();
      }
    }
  });

  it('leaves the list’s own button above the rows', async () => {
    const { container } = await render(
      <ConversationTimeline
        projection={projectionOf(
          Array.from({ length: 30 }, (_, index) =>
            userMessage(`m${index}`, index, `Message ${index}`),
          ),
        )}
        status="live"
      />,
      { height: 300 },
    );
    await frames();
    const scroller = container.querySelector<HTMLElement>('.cui-timeline');
    await act(async () => scroller?.scrollTo({ top: 40 }));
    await frames();
    const button = container.querySelector('.cui-to-end');
    if (button === null) throw new Error('No button.');
    const at = box(button);
    expect(
      button.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)),
    ).toBe(true);
  });
});

describe('every text', () => {
  /** A colour as it is seen over what is behind it, in 0–255. */
  function seen(colours: readonly string[]): readonly number[] {
    const canvas = document.createElement('canvas');
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    if (pen === null) throw new Error('No canvas.');
    for (const colour of ['#fff', ...colours]) {
      pen.fillStyle = colour;
      pen.fillRect(0, 0, 1, 1);
    }
    return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }
  const brightness = (rgb: readonly number[]) => {
    const [red = 0, green = 0, blue = 0] = rgb.map((each) => {
      const part = each / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  function contrast(element: Element): number {
    const behind: string[] = [];
    for (let each: Element | null = element; each !== null; each = each.parentElement) {
      behind.unshift(getComputedStyle(each).backgroundColor);
    }
    const back = brightness(seen(behind));
    const front = brightness(seen([...behind, getComputedStyle(element).color]));
    return (Math.max(back, front) + 0.05) / (Math.min(back, front) + 0.05);
  }

  for (const appearance of ['light', 'dark'] as const) {
    it(`reads on a ${appearance} page: 4.5 to 1 at least`, async () => {
      const problems: string[] = [];
      for (const item of [
        ...TEXT_ITEMS,
        assistantMessage('hidden', 90, '```ts\nconst a\u200b = 1;\n```'),
      ]) {
        const { container, rerender } = await render(
          <div className="consola-conversation">
            <TurnItemView item={item} />
          </div>,
          { appearance },
        );
        await frames(2);
        if (item.id === 'text-code') {
          await expect
            .poll(() => container.querySelectorAll('[class^="cui-code-"]:is(span)').length, {
              timeout: 30_000,
            })
            .toBeGreaterThan(25);
        }
        for (const element of container.querySelectorAll(
          '.cui-msg-time, .cui-code-title, .cui-msg-fold-button, .cui-item-detail, .cui-item-label, .cui-log-label, .cui-log-time, .cui-msg-step-text, .cui-code-hidden, .cui-markdown p, .cui-markdown li, .cui-markdown td, .cui-markdown th, .cui-markdown code, .cui-code-pre span, summary',
        )) {
          if (element.textContent?.trim() === '' || element.closest('[data-active]') !== null) {
            continue;
          }
          const ratio = contrast(element);
          if (ratio < 4.5) {
            problems.push(
              `${element.className || element.tagName} "${element.textContent?.slice(0, 20)}" ${ratio.toFixed(2)}`,
            );
          }
        }
        await rerender(null);
      }
      expect([...new Set(problems)]).toEqual([]);
    });
  }
});
