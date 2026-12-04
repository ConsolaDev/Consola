/**
 * The position rail over the work log, in a real page: a jump lands on the message whatever is
 * folded, hidden or not measured above it, stays there as the turn goes on, and the rail keeps out
 * of the rows' way. What the rail does by itself is `ConversationTimeline.browser.test.tsx`'s.
 */
import { RunId } from '@consola/conversation';
import type { OrchestrationV2Run, OrchestrationV2TurnItem } from '@consola/conversation';
import {
  applyCommandOutputFrame,
  EMPTY_COMMAND_OUTPUT,
} from '@consola/conversation-client/state/command-output';
import { act } from 'react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it } from 'vite-plus/test';

import type { CommandOutputUpdate, ConversationItemSource } from '../items/itemSource.ts';
import { logStateOf } from '../log/logState.ts';
import { FIXTURE_THREAD } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import { answer, command, edit, prompt, run, thought, threadOf } from '../testing/turns.ts';
import { ConversationTimeline } from './ConversationTimeline.tsx';

type Props = Partial<ComponentProps<typeof ConversationTimeline>>;

const runId = (turn: number) => RunId.make(`run-turn-${turn}`);

/** A turn: its message, words and groups of steps of different sizes, and its answer. */
function turnItems(turn: number, { steps = 6 }: { steps?: number } = {}) {
  const at = turn * 100;
  const options = { run: runId(turn), at };
  const words = Array.from({ length: (turn % 4) + 1 }, () => 'Some words of the answer.').join(
    '\n\n',
  );
  return [
    prompt(`ask-${turn}`, `Question ${turn}`, options),
    thought(`think-${turn}`, 'The timer is the suspect. It waits.', options),
    ...Array.from({ length: steps }, (_, step) =>
      command(`run-${turn}-${step}`, `pnpm test part-${step}`, options),
    ),
    answer(`said-${turn}`, `Halfway through turn ${turn}.\n\n${words}`, options),
    edit(`edit-${turn}-a`, 'src/a.ts', options),
    edit(`edit-${turn}-b`, 'src/b.ts', options),
    answer(`end-${turn}`, `Done with turn ${turn}.\n\n${words}`, options),
  ];
}

const ended = (turn: number): OrchestrationV2Run =>
  run(runId(turn), 'completed', {
    ordinal: turn + 1,
    from: turn * 100,
    to: turn * 100 + 60,
  });

const TURNS = 30;

/** Many finished turns, each folded to its time and its answer. */
const finished = (turns = TURNS) =>
  threadOf(
    Array.from({ length: turns }, (_, turn) => turnItems(turn)).flat(),
    Array.from({ length: turns }, (_, turn) => ended(turn)),
  );

/** The same, with a turn under way after them. */
const working = (items: readonly OrchestrationV2TurnItem[], turns = 10) =>
  threadOf(
    [...Array.from({ length: turns }, (_, turn) => turnItems(turn)).flat(), ...items],
    [
      ...Array.from({ length: turns }, (_, turn) => ended(turn)),
      run(runId(turns), 'running', { ordinal: turns + 1, from: turns * 100 }),
    ],
  );

const find = <E extends HTMLElement>(container: HTMLElement, selector: string): E => {
  const found = container.querySelector<E>(selector);
  if (found === null) throw new Error(`Nothing is ${selector}.`);
  return found;
};
const scrollerOf = (container: HTMLElement) => find(container, '.cui-timeline');
const distanceFromEnd = (element: HTMLElement) =>
  element.scrollHeight - element.scrollTop - element.clientHeight;

const draw = async (
  projection: ReturnType<typeof threadOf>,
  props: Props = {},
  { width, height = 600 }: { width?: number; height?: number } = {},
) => {
  const ui = (next: typeof projection, more: Props = {}) => (
    <div style={{ width, height }}>
      <ConversationTimeline projection={next} {...props} {...more} />
    </div>
  );
  const view = await render(ui(projection), { height });
  await expect
    .poll(
      async () => {
        await frames(2);
        return distanceFromEnd(scrollerOf(view.container));
      },
      { timeout: 10_000 },
    )
    .toBeLessThanOrEqual(2);
  return {
    container: view.container,
    redraw: async (next: typeof projection, more: Props = {}) => {
      await view.rerender(ui(next, more));
      await frames();
    },
  };
};

/** How far below the top of the view a message stands, or nothing while it is not drawn. */
const topOf = (container: HTMLElement, words: string): number => {
  const row = [...container.querySelectorAll('.cui-timeline-row')].find(
    (candidate) => candidate.querySelector('.cui-user-message')?.textContent === words,
  );
  return row === undefined
    ? Number.NaN
    : row.getBoundingClientRect().top - scrollerOf(container).getBoundingClientRect().top;
};

/** Presses the rail at the mark of the `index`th of `count` messages. */
const jump = async (container: HTMLElement, index: number, count: number) => {
  const strip = find(container, '.cui-rail-strip');
  const box = strip.getBoundingClientRect();
  await act(async () => {
    strip.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        clientX: box.left + 2,
        clientY: box.top + (box.height * index) / (count - 1),
      }),
    );
  });
};

/** Waits until the message stands where a jump leaves it, and for that to last. */
const landsOn = async (container: HTMLElement, words: string) => {
  await expect
    .poll(
      async () => {
        await frames();
        return Math.abs(topOf(container, words) - 24);
      },
      { timeout: 15_000 },
    )
    .toBeLessThan(2);
  await frames(12);
  expect(Math.abs(topOf(container, words) - 24)).toBeLessThan(2);
};

/** The turns whose bars say they run. */
const runningBars = (container: HTMLElement) =>
  [...container.querySelectorAll('.cui-rail-bar')].flatMap((bar, index) =>
    bar.hasAttribute('data-running') ? [index] : [],
  );

describe('a jump', () => {
  it('lands on the message over turns that are folded', async () => {
    const { container } = await draw(finished());
    for (const turn of [12, 3, 20, 1, 27]) {
      await jump(container, turn, TURNS);
      await landsOn(container, `Question ${turn}`);
    }
  });

  it('lands on it over turns that are open, whose groups were never measured', async () => {
    const state = logStateOf(FIXTURE_THREAD);
    for (let turn = 0; turn < TURNS; turn += 1) state.setFold(runId(turn), true);
    const { container } = await draw(finished());
    expect(container.textContent).toContain('Halfway through');
    for (const turn of [12, 3, 20, 1, 27]) {
      await jump(container, turn, TURNS);
      await landsOn(container, `Question ${turn}`);
    }
  });

  it('stays on it as a turn above it, out of sight, opens and folds', async () => {
    const { container } = await draw(finished());
    await jump(container, 12, TURNS);
    await landsOn(container, 'Question 12');
    // One further down does not move it either.
    const state = logStateOf(FIXTURE_THREAD);
    await act(async () => state.setFold(runId(20), true));
    await frames(8);
    expect(Math.abs(topOf(container, 'Question 12') - 24)).toBeLessThan(2);
    await act(async () => state.setFold(runId(20), false));
    // And the next jump finds its message among the entries as they are now.
    await act(async () => state.setFold(runId(2), true));
    await frames(8);
    await jump(container, 14, TURNS);
    await landsOn(container, 'Question 14');
    await act(async () => state.setFold(runId(2), false));
    await frames(8);
    await jump(container, 4, TURNS);
    await landsOn(container, 'Question 4');
  });

  it.each(['hideSuccessful', 'hideAll', 'zen'] as const)(
    'lands on it, with a mark for every message, with steps hidden: %s',
    async (toolCallVisibility) => {
      const { container } = await draw(finished(), { toolCallVisibility }, { height: 500 });
      expect(container.querySelectorAll('.cui-rail-bar').length).toBe(TURNS);
      for (const turn of [12, 3, 20]) {
        await jump(container, turn, TURNS);
        await landsOn(container, `Question ${turn}`);
      }
    },
  );

  const underWay = (steps: number) => [
    prompt('ask-live', 'Go on', { run: runId(10), at: 1000 }),
    ...Array.from({ length: steps }, (_, step) => [
      command(`live-${step}`, `pnpm lint part-${step}`, { run: runId(10), at: 1001 + step }),
      answer(`live-said-${step}`, `Part ${step} is fine.`, { run: runId(10), at: 1001 + step }),
    ]).flat(),
  ];

  it('to the turn under way, or one before it, is not pulled to the end by the next step', async () => {
    const { container, redraw } = await draw(working(underWay(20)), { status: 'live' });
    for (const [index, words] of [
      [10, 'Go on'],
      [8, 'Question 8'],
    ] as const) {
      await jump(container, index, 11);
      await landsOn(container, words);
      for (const steps of [21, 22, 23]) {
        await redraw(working(underWay(steps + index)), { status: 'live' });
        expect(Math.abs(topOf(container, words) - 24)).toBeLessThan(2);
      }
      expect(container.querySelector('.cui-to-end')).not.toBeNull();
    }
  });

  it.each([
    ['a list that ends short of where the view stood', 400],
    ['a list that still runs past it', 1600],
  ])(
    'to a message that steered a turn stays on it as the turn ends and folds above it, in %s',
    async (_list, words) => {
      const steered = [
        prompt('ask-live', 'Go on', { run: runId(10), at: 1000 }),
        ...underWay(8).slice(1),
        prompt('steer', 'Use pnpm', { run: runId(10), at: 1030, steer: true }),
        ...Array.from({ length: 12 }, (_, part) =>
          answer(`after-${part}`, `Part ${part}. ${'More words. '.repeat(40)}`, {
            run: runId(10),
            at: 1031 + part,
          }),
        ),
        answer('last', 'Words. '.repeat(words), { run: runId(10), at: 1050 }),
      ];
      const { container, redraw } = await draw(working(steered), { status: 'live' });
      await jump(container, 11, 12);
      await landsOn(container, 'Use pnpm');
      // The person reads it a moment: the view stands still (the virtualizer's 150 ms), so the rows
      // the fold draws are measured as they are drawn, not after.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
      const over = working(steered);
      await redraw({ ...over, runs: [...over.runs.slice(0, 10), ended(10)] }, { status: 'live' });
      await frames(12);
      expect(container.textContent).not.toContain('Part 3 is fine.');
      expect(Math.abs(topOf(container, 'Use pnpm') - 24)).toBeLessThan(2);
    },
  );

  it('that lands just short of the end is not pulled to it either', async () => {
    // As many steps as leave the message's end of the view a little short of the end.
    const { container, redraw } = await draw(working(underWay(4)), { status: 'live' });
    const scroller = scrollerOf(container);
    const frame = scroller.parentElement?.parentElement as HTMLElement;
    const rows = container.querySelectorAll('.cui-timeline-row');
    const ask = [...rows].find(
      (row) => row.querySelector('.cui-user-message')?.textContent === 'Go on',
    ) as HTMLElement;
    const under = scroller.scrollHeight + scroller.getBoundingClientRect().top;
    const height =
      under - scroller.scrollTop - ask.getBoundingClientRect().top + 24 - /* short by */ 30;
    await act(async () => {
      frame.style.height = `${height}px`;
    });
    await frames(8);
    expect(distanceFromEnd(scroller)).toBeLessThanOrEqual(2);
    await jump(container, 10, 11);
    await landsOn(container, 'Go on');
    expect(distanceFromEnd(scroller)).toBeGreaterThan(20);
    expect(distanceFromEnd(scroller)).toBeLessThan(40);
    await redraw(working(underWay(6)), { status: 'live' });
    await frames(8);
    expect(Math.abs(topOf(container, 'Go on') - 24)).toBeLessThan(2);
    // The person goes to the end, and it follows again.
    await act(async () => find<HTMLButtonElement>(container, '.cui-to-end').click());
    await redraw(working(underWay(9)), { status: 'live' });
    await frames(8);
    expect(distanceFromEnd(scroller)).toBeLessThanOrEqual(2);
  });
});

describe('the bar of a turn under way', () => {
  const asked = prompt('ask-live', 'Go on', { run: runId(10), at: 1000 });
  const done = command('live-1', 'pnpm lint', { run: runId(10), at: 1001 });

  it('pulses between its steps too, whatever the person’s setting', async () => {
    for (const items of [
      [asked],
      [asked, done],
      [asked, command('live-1', 'pnpm lint', { run: runId(10), at: 1001, status: 'running' })],
      [asked, done, answer('live-2', 'It is', { run: runId(10), at: 1002, streaming: true })],
    ]) {
      for (const toolCallVisibility of ['showAll', 'hideAll', 'zen'] as const) {
        const { container } = await draw(working(items), { status: 'live', toolCallVisibility });
        expect(runningBars(container)).toEqual([10]);
      }
    }
  });

  it('is the bar of the message that steered it last, and of none once it is over', async () => {
    const steered = [
      asked,
      done,
      prompt('steer', 'Use pnpm', { run: runId(10), at: 1002, steer: true }),
      command('live-2', 'pnpm test', { run: runId(10), at: 1003 }),
    ];
    const { container, redraw } = await draw(working(steered), { status: 'live' });
    expect(runningBars(container)).toEqual([11]);
    const over = working(steered);
    await redraw({ ...over, runs: [...over.runs.slice(0, 10), ended(10)] }, { status: 'live' });
    expect(runningBars(container)).toEqual([]);
  });

  it('does not pulse in a stored record, cut off in the middle of a step', async () => {
    const { container } = await draw(
      working([
        asked,
        command('cut', 'pnpm test', { run: runId(10), at: 1001, status: 'running' }),
      ]),
    );
    expect(runningBars(container)).toEqual([]);
  });
});

describe('what the person opens', () => {
  /** A source that prints a command's output when it is told to. */
  const printer = () => {
    const senders = new Map<string, (update: CommandOutputUpdate) => void>();
    const source: ConversationItemSource = {
      item: async () => null,
      commandOutput: ({ itemId }, onChange) => {
        senders.set(itemId, onChange);
        return () => senders.delete(itemId);
      },
    };
    const print = async (itemId: string, lines: number) => {
      const view = applyCommandOutputFrame(EMPTY_COMMAND_OUTPUT, {
        kind: 'append',
        text: 'line\n'.repeat(lines),
        truncated: false,
        running: true,
      });
      await act(async () => senders.get(itemId)?.({ view }));
      await frames(8);
    };
    return { source, print, senders };
  };
  const last = (more: readonly OrchestrationV2TurnItem[] = []) =>
    working([
      prompt('ask-live', 'Go on', { run: runId(10), at: 1000 }),
      command('live-1', 'seq 80', { run: runId(10), at: 1001, status: 'running' }),
      ...more,
    ]);
  const lineOf = (container: HTMLElement, words: string) => {
    const found = [...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
      (button) => button.textContent?.includes(words),
    );
    if (found === undefined) throw new Error(`No line says ${words}.`);
    return found;
  };

  it('does not pull the view back from where the rail went', async () => {
    const { source, print, senders } = printer();
    // A jump short enough that the opened row stays drawn, just out of sight.
    const { container } = await draw(
      last(),
      { status: 'live', itemSource: source },
      { height: 500 },
    );
    await act(async () => lineOf(container, 'seq 80').click());
    await frames();
    await jump(container, 8, 11);
    await frames(2);
    const top = topOf(container, 'Question 8');
    expect(senders.size).toBe(1);
    for (const lines of [10, 30, 60]) await print('live-1', lines);
    expect(Math.abs(topOf(container, 'Question 8') - top)).toBeLessThan(2);
    expect(Math.abs(topOf(container, 'Question 8') - 24)).toBeLessThan(2);
  });

  it('comes into sight after a jump, and is not taken back to where the jump went', async () => {
    const { container } = await draw(finished(), {}, { height: 500 });
    await jump(container, 12, TURNS);
    await frames(1);
    // The turn's own line, pressed at once: its groups open under it.
    const view = scrollerOf(container).getBoundingClientRect();
    const folds = [...container.querySelectorAll<HTMLButtonElement>('.cui-log-turn-button')].filter(
      (button) => button.getBoundingClientRect().top > view.top + 24,
    );
    const fold = folds[0] as HTMLButtonElement;
    await act(async () => fold.click());
    await frames(12);
    await landsOn(container, 'Question 12');
    const group = [
      ...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]'),
    ].findLast((button) => {
      const box = button.getBoundingClientRect();
      return (
        box.top > view.top &&
        box.bottom <= view.bottom &&
        button.closest('[data-entry-kind="work"]')
      );
    }) as HTMLButtonElement;
    await act(async () => group.click());
    await frames(20);
    const body = document.getElementById(group.getAttribute('aria-controls') ?? '');
    expect(body).not.toBeNull();
    const top = scrollerOf(container).scrollTop;
    expect((body as HTMLElement).getBoundingClientRect().bottom).toBeLessThanOrEqual(view.bottom);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(scrollerOf(container).scrollTop).toBe(top);
  });
});

describe('the rail’s place', () => {
  afterEach(() => {
    for (const style of document.querySelectorAll('style[data-bars]')) style.remove();
  });

  // Past 832px of column, the margin is (width - 832) / 2: 48px of it at 928, where the rail shows.
  it.each([360, 780, 927, 928, 940, 1000, 1400])(
    'is clear of the rows and of what shows on hover: %ipx wide',
    async (width) => {
      // A scrollbar that takes room, as the desktop's does.
      const bars = document.createElement('style');
      bars.dataset['bars'] = '';
      bars.textContent = '::-webkit-scrollbar { width: 8px; height: 8px; }';
      document.head.append(bars);
      const state = logStateOf(FIXTURE_THREAD);
      state.setFold(runId(2), true);
      const { container } = await draw(finished(3), {}, { width, height: 900 });
      await frames(8);
      // Everything that shows on hover, or with the keyboard, shown.
      for (const shown of container.querySelectorAll<HTMLElement>('.cui-msg-meta')) {
        shown.style.opacity = '1';
      }
      for (const shown of container.querySelectorAll<HTMLElement>('.cui-log-time')) {
        shown.style.display = 'inline';
      }
      const rail = find(container, '.cui-rail');
      expect(getComputedStyle(rail).opacity).toBe(width >= 928 ? '1' : '0');
      await act(async () => find(container, '.cui-rail-strip').focus());
      await frames(20);
      const right = Math.max(
        rail.getBoundingClientRect().right,
        ...[...container.querySelectorAll('.cui-rail-bar, .cui-rail-strip, .cui-rail-step')].map(
          (part) => part.getBoundingClientRect().right,
        ),
      );
      const rows = [
        ...container.querySelectorAll(
          '.cui-log-line, .cui-log-turn-button, .cui-log-time, .cui-msg-meta, .cui-msg-meta button, .cui-markdown, .cui-user-message',
        ),
      ];
      expect(rows.length).toBeGreaterThan(10);
      const left = Math.min(...rows.map((row) => row.getBoundingClientRect().left));
      expect(right).toBeLessThanOrEqual(left);
      // Nothing of it makes the pane wider.
      const list = scrollerOf(container);
      expect(list.scrollWidth).toBe(list.clientWidth);
      await act(async () => find(container, '.cui-rail-strip').blur());
    },
  );
});
