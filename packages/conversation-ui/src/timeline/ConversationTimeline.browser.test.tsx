/**
 * The timeline in a real page: a long conversation draws only the rows near the view, it opens
 * at the end and follows the end while the person is there, stays where they scrolled to, and
 * says where the thread stands.
 */
import { NodeId, ProviderTurnId, RunId } from '@consola/conversation';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { act } from 'react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { commands as pageCommands } from 'vite-plus/test/browser';

import {
  assistantMessage,
  FIXTURE_AT,
  FIXTURE_THREAD,
  itemBase,
  projectionOf,
  userMessage,
} from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import { ConversationTimeline } from './ConversationTimeline.tsx';

const ROWS = 2000;

const commands = pageCommands as unknown as { reduceMotion(reduce: boolean): Promise<void> };

afterEach(async () => {
  await commands.reduceMotion(false);
});

const conversation = (count: number): OrchestrationV2TurnItem[] =>
  Array.from({ length: count }, (_, index) =>
    index % 2 === 0
      ? userMessage(`user-${index}`, index, `Question ${index}`)
      : assistantMessage(`assistant-${index}`, index, `Answer ${index}, with a paragraph of text.`),
  );

const scrollerOf = (container: HTMLElement) =>
  container.querySelector('.cui-timeline') as HTMLElement;

const distanceFromEnd = (element: HTMLElement) =>
  element.scrollHeight - element.scrollTop - element.clientHeight;

/** Waits until the view has settled at its end. */
async function settledAtEnd(element: HTMLElement): Promise<void> {
  await expect
    .poll(
      async () => {
        await frames(2);
        return distanceFromEnd(element);
      },
      { timeout: 10_000 },
    )
    .toBeLessThanOrEqual(2);
}

describe('a long conversation', () => {
  it('draws only the rows near the view, and opens at the end', async () => {
    const items = conversation(ROWS);
    const { container } = await render(<ConversationTimeline projection={projectionOf(items)} />);
    const scroller = scrollerOf(container);
    await settledAtEnd(scroller);
    const drawn = container.querySelectorAll('.cui-timeline-row');
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.length).toBeLessThan(60);
    expect(container.textContent).toContain(`Answer ${ROWS - 1}`);
    expect(container.textContent).not.toContain('Question 0');
  });

  it('follows the end as items arrive and an answer grows, while the person is there', async () => {
    const items = conversation(200);
    const view = await render(<ConversationTimeline projection={projectionOf(items)} />);
    const scroller = scrollerOf(view.container);
    await settledAtEnd(scroller);

    const asked = [...items, userMessage('user-next', 200, 'One more question')];
    await view.rerender(<ConversationTimeline projection={projectionOf(asked)} />);
    await settledAtEnd(scroller);
    expect(view.container.textContent).toContain('One more question');

    const longAnswer = Array.from({ length: 40 }, (_, line) => `Line ${line} of the answer.`).join(
      '\n\n',
    );
    for (const text of ['Line 0 of the answer.', longAnswer]) {
      await view.rerender(
        <ConversationTimeline
          projection={projectionOf([...asked, assistantMessage('streaming', 201, text, true)])}
          status="live"
        />,
      );
      await settledAtEnd(scroller);
    }
    expect(view.container.textContent).toContain('Line 39 of the answer.');
  });

  it('stays where the person scrolled to, and offers a way back to the latest', async () => {
    const items = conversation(200);
    const view = await render(<ConversationTimeline projection={projectionOf(items)} />);
    const scroller = scrollerOf(view.container);
    await settledAtEnd(scroller);

    await act(async () => {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll'));
    });
    await frames();
    await view.rerender(
      <ConversationTimeline
        projection={projectionOf([...items, userMessage('user-new', 200, 'Something new')])}
      />,
    );
    await frames();
    expect(scroller.scrollTop).toBeLessThan(200);
    const back = view.container.querySelector<HTMLButtonElement>('.cui-to-end');
    expect(back?.textContent).toBe('Jump to the latest');
    // Offered, never focused by itself.
    expect(document.activeElement).not.toBe(back);

    await act(async () => back?.focus());
    await act(async () => back?.click());
    await settledAtEnd(scroller);
    expect(view.container.textContent).toContain('Something new');
    await expect.poll(() => view.container.querySelector('.cui-to-end')).toBeNull();
    // The keyboard stays in the conversation, on the list, as the button goes.
    expect(document.activeElement).toBe(scroller);
  });

  it('keeps the end in sight when the view itself gets shorter or taller, while following', async () => {
    const items = conversation(200);
    const view = await render(<ConversationTimeline projection={projectionOf(items)} />);
    const scroller = scrollerOf(view.container);
    await settledAtEnd(scroller);
    const box = view.container.querySelector<HTMLElement>('.radix-themes > div');
    for (const height of ['300px', '450px', '200px']) {
      await act(async () => {
        if (box !== null) box.style.height = height;
      });
      await settledAtEnd(scroller);
    }
  });

  it('keeps following through a scroll event read after the view got shorter, before it kept the end', async () => {
    const items = conversation(200);
    const view = await render(<ConversationTimeline projection={projectionOf(items)} />);
    const scroller = scrollerOf(view.container);
    await settledAtEnd(scroller);
    const box = view.container.querySelector<HTMLElement>('.radix-themes > div');
    // A frame dispatches its scroll events before its resize observations: one queued before the
    // view got shorter (the end kept as a row was measured) reads the new size, short of the end,
    // with nothing moved. It is not the person leaving.
    await act(async () => {
      if (box !== null) box.style.height = '300px';
      scroller.dispatchEvent(new Event('scroll'));
    });
    await settledAtEnd(scroller);
    expect(view.container.querySelector('.cui-to-end')).toBeNull();
  });
});

describe('the position rail', () => {
  const part = (container: HTMLElement, selector: string) =>
    container.querySelector<HTMLElement>(`.cui-rail-${selector}`) as HTMLElement;
  const key = async (element: HTMLElement, name: string) =>
    act(async () => {
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
      );
    });
  /** Waits until the message that says `words` is drawn where a jump leaves it. */
  const landsOn = async (container: HTMLElement, words: string) =>
    expect
      .poll(
        async () => {
          await frames();
          const row = [...container.querySelectorAll('.cui-timeline-row')].find(
            (candidate) =>
              candidate.querySelector('.cui-user-message')?.textContent?.startsWith(words) === true,
          );
          if (row === undefined) return Number.POSITIVE_INFINITY;
          const top = scrollerOf(container).getBoundingClientRect().top;
          return Math.abs(row.getBoundingClientRect().top - top - 24);
        },
        { timeout: 15_000 },
      )
      .toBeLessThan(3);
  const opened = async (count = 400) => {
    const view = await render(
      <ConversationTimeline projection={projectionOf(conversation(count))} />,
    );
    await settledAtEnd(scrollerOf(view.container));
    return view;
  };

  it('previews on hover and goes to a message on a press, leaving the keyboard alone', async () => {
    const { container } = await opened();
    const strip = part(container, 'strip');
    const box = strip.getBoundingClientRect();
    const at = (type: string) =>
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: box.left + 4,
        clientY: box.top + box.height / 2,
      });
    await act(async () => void strip.dispatchEvent(at('mousemove')));
    expect(part(container, 'preview').textContent).toContain('Question 200');
    const before = document.activeElement;
    await act(async () => void strip.dispatchEvent(at('click')));
    await landsOn(container, 'Question 200');
    expect(container.querySelector('.cui-to-end')).not.toBeNull();
    expect(document.activeElement).toBe(before);
    // Every row is measured: each starts where the one before it ends, with no gap.
    await expect
      .poll(async () => {
        await frames();
        const boxes = [...container.querySelectorAll('.cui-timeline-row')].map((row) =>
          row.getBoundingClientRect(),
        );
        return Math.max(
          ...boxes.slice(1).map((next, index) => Math.abs(next.top - (boxes[index]?.bottom ?? 0))),
        );
      })
      .toBeLessThan(2);
  });

  it('previews with the arrows, and goes there with Enter', async () => {
    const { container } = await opened();
    const strip = part(container, 'strip');
    const top = scrollerOf(container).scrollTop;
    await act(async () => strip.focus());
    await key(strip, 'End');
    await key(strip, 'ArrowUp');
    expect(strip.getAttribute('aria-label')).toBe('Jump to message: Question 396');
    expect(scrollerOf(container).scrollTop).toBe(top);
    await key(strip, 'Escape');
    expect(part(container, 'preview')).toBeNull();
    await key(strip, 'Home');
    await key(strip, 'Enter');
    await expect
      .poll(
        async () => {
          await frames();
          return scrollerOf(container).scrollTop;
        },
        { timeout: 15_000 },
      )
      .toBe(0);
  });

  it('goes a turn at a time with Previous and Next', async () => {
    const { container } = await opened();
    const strip = part(container, 'strip');
    const step = (direction: string) =>
      container.querySelector<HTMLButtonElement>(
        `.cui-rail-step[data-direction="${direction}"]`,
      ) as HTMLButtonElement;
    expect(step('next').disabled).toBe(true);
    const box = strip.getBoundingClientRect();
    await act(
      async () =>
        void strip.dispatchEvent(
          new MouseEvent('click', { bubbles: true, clientY: box.top + box.height / 2 }),
        ),
    );
    await landsOn(container, 'Question 200');
    // The scroll has ended: the view knows where it stands.
    await expect.poll(() => step('next').disabled).toBe(false);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
    await act(async () => step('next').click());
    await landsOn(container, 'Question 202');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
    await act(async () => step('previous').click());
    await landsOn(container, 'Question 200');
  });

  it('stays away until there are two messages', async () => {
    const one = await render(<ConversationTimeline projection={projectionOf(conversation(2))} />);
    expect(one.container.querySelector('.cui-rail')).toBeNull();
    const two = await render(<ConversationTimeline projection={projectionOf(conversation(4))} />);
    await frames();
    expect(two.container.querySelectorAll('.cui-rail-bar').length).toBe(2);
  });

  it.each([
    [1400, '1'],
    [600, '0'],
  ])('shows at rest only where the margin has room: %ipx wide', async (width, opacity) => {
    const { container } = await render(
      <div style={{ width, height: 600 }}>
        <ConversationTimeline projection={projectionOf(conversation(8))} />
      </div>,
    );
    await frames();
    expect(getComputedStyle(container.querySelector('.cui-rail') as Element).opacity).toBe(opacity);
  });
});

describe('for a screen reader', () => {
  it('is a list, not a live region, and announces a summary of each new item', async () => {
    const items = conversation(4);
    const view = await render(<ConversationTimeline projection={projectionOf(items)} />);
    expect(view.container.querySelector('[role="log"]')).toBeNull();
    const list = view.container.querySelector('.cui-timeline-rows');
    expect(list?.tagName).toBe('UL');
    expect(list?.closest('[aria-live]')).toBeNull();
    const live = view.container.querySelector('.cui-timeline-frame > [aria-live="polite"]');
    // What was there when the view opened is not read out.
    expect(live?.textContent).toBe('');

    await view.rerender(
      <ConversationTimeline
        projection={projectionOf([
          ...items,
          userMessage('user-asked', 4, 'Run the benchmark too.'),
          assistantMessage('assistant-answered', 5, 'Running it now.'),
        ])}
      />,
    );
    await expect.poll(() => live?.textContent).toBe('A message was sent. The agent answered.');
    // Never an item's own text.
    expect(live?.textContent).not.toContain('benchmark');
  });
});

describe('where the thread stands', () => {
  it('says it is loading, reconnecting or refused, and when nothing has been said', async () => {
    const loading = await render(<ConversationTimeline projection={null} status="loading" />);
    expect(loading.container.querySelector('[role="status"]')?.textContent).toBe(
      'Loading the conversation…',
    );
    const reconnecting = await render(
      <ConversationTimeline projection={projectionOf(conversation(2))} status="reconnecting" />,
    );
    expect(reconnecting.container.querySelector('[role="status"]')?.textContent).toBe(
      'Reconnecting…',
    );
    expect(reconnecting.container.textContent).toContain('Question 0');
    const failed = await render(
      <ConversationTimeline
        error="This session does not serve that thread."
        projection={null}
        status="failed"
      />,
    );
    expect(failed.container.querySelector('[role="status"]')?.textContent).toBe(
      'This session does not serve that thread.',
    );
    const empty = await render(
      <ConversationTimeline projection={projectionOf([])} status="live" />,
    );
    expect(empty.container.textContent).toContain('Nothing has been said yet.');
  });

  /** An element's text column: its box, less its own padding. */
  const columnOf = (container: HTMLElement, selector: string) => {
    const element = container.querySelector(selector) as HTMLElement;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: box.left + Number.parseFloat(style.paddingLeft),
      right: box.right - Number.parseFloat(style.paddingRight),
    };
  };

  it.each([1400, 320])('keeps the items’ column, in a pane %i pixels wide', async (width) => {
    const drawn = async (ui: ReactNode, selector: string) => {
      const { container } = await render(<div style={{ width, height: 600 }}>{ui}</div>);
      await frames();
      return columnOf(container, selector);
    };
    const item = await drawn(
      <ConversationTimeline projection={projectionOf(conversation(2))} status="live" />,
      '.cui-item',
    );
    // 52rem, and centred, where the pane has the room; a row's gutter from its edges where not.
    expect(item.right - item.left).toBe(width === 1400 ? 832 : 288);
    // While it loads, its shape stands in the items' column (the line is a screen reader's alone).
    const loading = <ConversationTimeline projection={null} status="loading" />;
    expect(await drawn(loading, '.cui-timeline-placeholder')).toEqual(item);
    expect(
      await drawn(
        <ConversationTimeline projection={projectionOf(conversation(2))} status="reconnecting" />,
        '.cui-timeline-status',
      ),
    ).toEqual(item);
    expect(
      await drawn(
        <ConversationTimeline projection={null} status="failed" />,
        '.cui-timeline-status',
      ),
    ).toEqual(item);
    expect(
      await drawn(
        <ConversationTimeline projection={projectionOf([])} status="live" />,
        '.cui-timeline-empty',
      ),
    ).toEqual(item);
  });

  it('stands the shape of messages in the loading line’s place, late and unsaid', async () => {
    const view = await render(<ConversationTimeline projection={null} status="loading" />);
    const placeholder = view.container.querySelector<HTMLElement>('.cui-timeline-placeholder');
    // A screen reader hears the line alone, and the page draws the shape alone.
    expect(placeholder?.getAttribute('aria-hidden')).toBe('true');
    expect(placeholder?.textContent).toBe('');
    const line = view.container.querySelector<HTMLElement>('[role="status"]');
    expect(line?.textContent).toBe('Loading the conversation…');
    expect(line?.getBoundingClientRect().height).toBeLessThanOrEqual(1);
    // A message's bubble, with two lines in it, then an answer's step and three lines of text.
    expect(
      placeholder?.querySelectorAll('.cui-placeholder-ask > .cui-placeholder-bone'),
    ).toHaveLength(2);
    expect(
      placeholder?.querySelectorAll('.cui-placeholder-answer .cui-placeholder-bone'),
    ).toHaveLength(4);
    // It comes in once, after a moment; then a light passes along each line, over and over.
    const motions = placeholder?.getAnimations({ subtree: true }) ?? [];
    const comingIn = motions.filter((motion) => motion.effect?.getTiming().iterations === 1);
    const light = motions.filter((motion) => motion.effect?.getTiming().iterations === Infinity);
    expect(comingIn.length).toBeGreaterThan(0);
    for (const motion of comingIn) {
      expect(motion.effect?.getTiming().delay).toBeGreaterThanOrEqual(200);
    }
    expect(light).toHaveLength(6);
    // One line after another, from the bubble down.
    const delays = light.map((motion) => Number(motion.effect?.getTiming().delay));
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(new Set(delays).size).toBe(6);
    await expect
      .poll(() => placeholder && getComputedStyle(placeholder).opacity, { timeout: 5000 })
      .toBe('1');
    // It is gone with the first items, and a line about a thread already shown has none.
    await view.rerender(
      <ConversationTimeline projection={projectionOf(conversation(2))} status="live" />,
    );
    expect(view.container.querySelector('.cui-timeline-placeholder')).toBeNull();
    await view.rerender(
      <ConversationTimeline projection={projectionOf(conversation(2))} status="reconnecting" />,
    );
    expect(view.container.querySelector('.cui-timeline-placeholder')).toBeNull();
  });

  it('keeps the shape of messages still for a person who asks for less motion', async () => {
    await commands.reduceMotion(true);
    const view = await render(<ConversationTimeline projection={null} status="loading" />);
    const placeholder = view.container.querySelector<HTMLElement>('.cui-timeline-placeholder');
    // It still waits a moment before it shows, and then it is simply there.
    const motions = placeholder?.getAnimations({ subtree: true }) ?? [];
    expect(motions.map((motion) => motion.effect?.getTiming().iterations)).toEqual([1]);
    expect(motions[0]?.effect?.getTiming().delay).toBeGreaterThanOrEqual(200);
    await expect
      .poll(() => placeholder && getComputedStyle(placeholder).opacity, { timeout: 5000 })
      .toBe('1');
  });

  it('never scrolls a view too short for the shape of messages', async () => {
    const view = await render(<ConversationTimeline projection={null} status="loading" />, {
      height: 120,
    });
    await frames();
    const scroller = scrollerOf(view.container);
    expect(scroller.scrollHeight).toBe(scroller.clientHeight);
  });
});

describe('usage limits and MCP sign-in notices', () => {
  it('collapses adjacent MCP sign-in notices into one expandable row', async () => {
    const notices: OrchestrationV2TurnItem[] = [
      userMessage('u1', 0, 'Hi'),
      {
        ...itemBase('sign-in-1', 1),
        type: 'system_notice',
        message: 'The notion MCP server needs a sign-in before Claude can use it.',
        mcpSignIn: { server: 'notion' },
      },
      {
        ...itemBase('sign-in-2', 2),
        type: 'system_notice',
        message: 'The miro MCP server needs a sign-in before Claude can use it.',
        mcpSignIn: { server: 'miro' },
      },
    ];
    const { container } = await render(<ConversationTimeline projection={projectionOf(notices)} />);
    await frames();
    const rows = container.querySelectorAll('.cui-timeline-row');
    expect(rows).toHaveLength(2);
    const details = container.querySelector<HTMLDetailsElement>('details.cui-disclosure');
    expect(details?.open).toBe(false);
    expect(details?.querySelector('summary')?.textContent).toBe('2 MCP servers need a sign-in');
    await act(async () => {
      details?.querySelector('summary')?.click();
    });
    expect(details?.open).toBe(true);
    expect(details?.textContent).toContain('notion');
    expect(details?.textContent).toContain('miro');
  });

  it('hides duplicate usage-limit rows when the composer strip shows the active stop', async () => {
    const runId = RunId.make('run-limit');
    const rootNodeId = NodeId.make('node-root');
    const providerTurnId = ProviderTurnId.make('turn-limit');
    const base = projectionOf([
      { ...userMessage('u1', 0, 'Hi'), runId, nodeId: rootNodeId },
      {
        ...assistantMessage(
          'a1',
          1,
          "You've hit your 5-hour limit · resets 3:20pm (Europe/Stockholm)",
        ),
        runId,
        nodeId: rootNodeId,
        providerTurnId,
      },
      {
        ...itemBase('e1', 2, 'failed'),
        runId,
        nodeId: rootNodeId,
        providerTurnId,
        type: 'error',
        failure: {
          class: 'usage_limit',
          message: 'Claude API rate limit reached. Try again later.',
          code: 'api_error_429',
          retryable: false,
          resetAt: '2026-12-02T14:20:00.000Z',
        },
      },
    ]);
    const projection = {
      ...base,
      runs: [
        {
          ...({} as (typeof base.runs)[number]),
          id: runId,
          threadId: FIXTURE_THREAD,
          ordinal: 1,
          rootNodeId,
          status: 'failed' as const,
          requestedAt: FIXTURE_AT,
          startedAt: FIXTURE_AT,
          completedAt: FIXTURE_AT,
        },
      ],
    };
    const { container, rerender } = await render(
      <ConversationTimeline hideUsageLimitNotice projection={projection} />,
    );
    await frames();
    expect(container.querySelectorAll('.cui-timeline-row')).toHaveLength(1);
    expect(container.textContent).not.toContain('5-hour limit');
    expect(container.textContent).not.toContain('rate limit reached');

    await rerender(<ConversationTimeline hideUsageLimitNotice={false} projection={projection} />);
    await frames();
    expect(container.querySelectorAll('.cui-timeline-row')).toHaveLength(3);
  });
});

describe('pictures on the conversation’s own computer', () => {
  it('load without moving what the person reads, scrolling up, down and up again', async () => {
    const canvas = new OffscreenCanvas(1600, 1000);
    canvas.getContext('2d')?.fillRect(0, 0, 1600, 1000);
    const picture = await canvas.convertToBlob({ type: 'image/png' });
    const loadLocalImage = async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return picture;
    };
    const items = conversation(60).map((item, index) =>
      index % 6 === 0
        ? userMessage(`user-${index}`, index, `A picture\n\n![shot](/tmp/${index}.png)`)
        : item,
    );
    const { container } = await render(
      <ConversationTimeline loadLocalImage={loadLocalImage} projection={projectionOf(items)} />,
    );
    const scroller = scrollerOf(container);
    const loaded = async () => {
      await expect
        .poll(async () => {
          await frames(2);
          return container.querySelector('[data-loading-image]');
        })
        .toBeNull();
    };
    await loaded();
    await settledAtEnd(scroller);
    expect(container.querySelector('img')).not.toBeNull();

    const rowsInView = () => {
      const view = scroller.getBoundingClientRect();
      const tops = new Map<string | undefined, number>();
      for (const row of container.querySelectorAll<HTMLElement>('.cui-timeline-row')) {
        const { top, bottom } = row.getBoundingClientRect();
        if (bottom > view.top && top < view.bottom) tops.set(row.dataset.index, top);
      }
      return tops;
    };
    let compared = 0;
    for (const step of [-150, 150, -150]) {
      for (let moves = 0; moves < 10; moves += 1) {
        const before = rowsInView();
        await act(async () => {
          scroller.scrollTop += step;
          scroller.dispatchEvent(new Event('scroll'));
        });
        await loaded();
        for (const [index, top] of rowsInView()) {
          const was = before.get(index);
          if (was === undefined) continue;
          compared += 1;
          expect(Math.abs(top - (was - step)), `row ${index}`).toBeLessThanOrEqual(2);
        }
      }
    }
    expect(compared).toBeGreaterThan(30);
  });
});
