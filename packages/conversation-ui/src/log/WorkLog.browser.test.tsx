/**
 * The work log in a real page: one line per step, groups and folds opened with the keyboard, what
 * an opened row reads and draws (and that a closed one reads nothing), the turn under way, images,
 * and that nothing an agent or a program wrote becomes markup.
 */
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import {
  applyCommandOutputFrame,
  EMPTY_COMMAND_OUTPUT,
} from '@consola/conversation-client/state/command-output';
import { act } from 'react';
import type { ComponentProps } from 'react';
import { userEvent } from 'vite-plus/test/browser';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { workspacePreparationTurnItemId } from '@consola/conversation/worktrees';

import type { CommandOutputUpdate, ConversationItemSource } from '../items/itemSource.ts';
import { contrastOf } from '../testing/contrast.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import {
  answer,
  checkpoint,
  command,
  edit,
  failure,
  notice,
  prompt,
  question,
  readImage,
  run,
  RUN_1,
  subagent,
  thought,
  threadOf,
  tool,
  WORKSPACE_ROOT,
} from '../testing/turns.ts';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { NOT_KEPT_WORDS, TRY_AGAIN } from './CommandOutput.tsx';
import { forgetLogStates } from './logState.ts';

type Props = Partial<ComponentProps<typeof ConversationTimeline>>;

const draw = async (
  projection: OrchestrationV2ThreadProjection,
  props: Props = {},
  options: { appearance?: Appearance; height?: number } = {},
) => {
  const ui = (next: OrchestrationV2ThreadProjection, more: Props = {}) => (
    <ConversationTimeline projection={next} workspaceRoot={WORKSPACE_ROOT} {...props} {...more} />
  );
  const view = await render(ui(projection), options);
  await frames();
  return {
    container: view.container,
    redraw: async (next: OrchestrationV2ThreadProjection, more: Props = {}) => {
      await view.rerender(ui(next, more));
      await frames();
    },
  };
};

const buttons = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'),
];

afterEach(() => {
  vi.useRealTimers();
});

/** The line that says `words`. */
function line(container: HTMLElement, words: string): HTMLButtonElement {
  const found = buttons(container).find((button) => button.textContent?.includes(words));
  if (found === undefined) {
    throw new Error(`No line says ${words}: ${container.textContent}`);
  }
  return found;
}

const press = async (container: HTMLElement, words: string) => {
  await act(async () => line(container, words).click());
  await frames();
};

/** What an app reads, answered by hand, with every ask kept. */
function sourceOf(items: Readonly<Record<string, Partial<OrchestrationV2TurnItem> | null>> = {}) {
  const asked: string[] = [];
  const followed: string[] = [];
  const stopped: string[] = [];
  const senders = new Map<string, (update: CommandOutputUpdate) => void>();
  const source: ConversationItemSource = {
    item: async ({ itemId }) => {
      asked.push(itemId);
      const item = items[itemId];
      if (item === undefined) throw new Error('The host is restarting.');
      return item as OrchestrationV2TurnItem | null;
    },
    commandOutput: ({ itemId }, onChange) => {
      followed.push(itemId);
      senders.set(itemId, onChange);
      return () => stopped.push(itemId);
    },
  };
  let view = EMPTY_COMMAND_OUTPUT;
  /** Sends a command's next words, or its last. */
  const print = async (itemId: string, text: string, running = true) => {
    view = applyCommandOutputFrame(view, { kind: 'append', text, truncated: false, running });
    await act(async () => senders.get(itemId)?.({ view }));
    await frames();
  };
  return { source, asked, followed, stopped, senders, print };
}

const FAILED = [run(RUN_1, 'failed', { to: 9 })];
const RUNNING = [run(RUN_1, 'running')];
/** Steps as rows of their own: those of a run that failed. */
const rowsOf = (...items: OrchestrationV2TurnItem[]) =>
  threadOf([...items, failure('broke')], FAILED);

describe('a finished turn', () => {
  const turn = threadOf(
    [
      prompt('ask', 'Fix it.'),
      command('a', 'git status', { at: 2 }),
      command('b', 'pnpm test', { at: 4 }),
      answer('end', 'Fixed.', { at: 760 }),
      checkpoint('changed', ['src/a.ts', 'src/b.ts']),
    ],
    [run(RUN_1, 'completed', { from: 0, to: 760 })],
  );

  it('is its answer and the files it changed, and opens and closes with the keyboard', async () => {
    const { container } = await draw(turn);
    expect(container.textContent).toContain('Fixed.');
    expect(container.textContent).not.toContain('Ran 2 commands');
    const fold = line(container, 'Worked for 12m 40s');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fold.focus();
    await userEvent.keyboard('{Enter}');
    await frames();
    expect(line(container, 'Worked for').getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Ran 2 commands');
    // The keyboard stays on the line it pressed.
    expect(document.activeElement).toBe(line(container, 'Worked for'));
    await userEvent.keyboard(' ');
    await frames();
    expect(container.textContent).not.toContain('Ran 2 commands');

    await press(container, '2 files changed');
    expect(container.textContent).toContain('src/b.ts');
  });

  it('draws the same without a host: a stored record', async () => {
    const { container } = await draw(turn, { status: undefined, itemSource: undefined });
    expect(line(container, 'Worked for 12m 40s')).toBeDefined();
  });

  it("keeps the host's worktree preparation its own quiet line, never a step of the log", async () => {
    // The orchestration records a first message's wait for its worktree as a command of the run,
    // told apart by its id alone.
    const preparation: OrchestrationV2TurnItem = {
      ...command('preparation', 'Preparing workspace', { at: 1, title: 'Workspace ready' }),
      id: workspacePreparationTurnItemId(RUN_1),
    };
    const { container } = await draw(
      threadOf(
        [
          prompt('ask', 'Fix it.'),
          preparation,
          command('a', 'git status', { at: 2 }),
          command('b', 'pnpm test', { at: 4 }),
          answer('end', 'Fixed.', { at: 760 }),
        ],
        [run(RUN_1, 'completed', { from: 0, to: 760 })],
      ),
    );
    const notice = () => container.querySelector('.cui-notice');
    // The turn's fold hides its steps, never the line.
    expect(notice()?.textContent).toBe('Set up a worktree');
    await press(container, 'Worked for');
    expect(container.textContent).toContain('Ran 2 commands');
    expect(container.textContent).not.toContain('Ran 3 commands');
    await press(container, 'Ran 2 commands');
    const labels = [...container.querySelectorAll('.cui-log-label')].map(
      (each) => each.textContent,
    );
    expect(labels).toContain('git status');
    expect(labels.join(' ')).not.toContain('Preparing workspace');
    expect(notice()?.textContent).toBe('Set up a worktree');
  });
});

describe('a group and its rows', () => {
  const steps = [
    command('find', `cd ${WORKSPACE_ROOT} && grep -rn "sleep(" ${WORKSPACE_ROOT}/src`, {
      title: 'Find the tests that sleep',
    }),
    thought('why', 'The **timer** is the suspect. It waits.'),
    command('plain', `cd ${WORKSPACE_ROOT} && cat ${WORKSPACE_ROOT}/src/clock.ts`),
    edit('change', `${WORKSPACE_ROOT}/src/clock.ts`, { additions: 3, deletions: 1 }),
    command('bad', 'pnpm test', { status: 'failed', exitCode: 1, title: 'Run the suite' }),
  ];
  const thread = threadOf([answer('say', 'Looking.'), ...steps, question('asks', null)], RUNNING);

  it('is one summary line, which a screen reader opens to a list of named rows', async () => {
    const { container } = await draw(thread, { status: 'live' });
    const summary = line(container, 'Ran 3 commands and changed 1 file');
    expect(summary.tagName).toBe('BUTTON');
    // It says that a step of it failed, in words and in the colour of a failure.
    const failed = summary.querySelector<HTMLElement>('.cui-log-outcome[data-failed]');
    expect(failed?.textContent).toBe('· 1 failed');
    expect(failed === null ? '' : getComputedStyle(failed).color).not.toBe(
      getComputedStyle(summary).color,
    );
    expect(failed?.getBoundingClientRect().width).toBeGreaterThan(20);
    summary.focus();
    await userEvent.keyboard('{Enter}');
    await frames();
    const list = container.querySelector('.cui-log-rows');
    expect(list?.tagName).toBe('UL');
    expect(list?.getAttribute('aria-label')).toBe('Steps');
    const rows = [...(list?.querySelectorAll('li[data-step]') ?? [])];
    const words = rows.map((row) => row.querySelector('.cui-log-words')?.textContent);
    expect(words).toEqual([
      'Find the tests that sleep',
      'The timer is the suspect.',
      'cat src/clock.ts',
      'Edited src/clock.ts+3−1, 3 lines added, 1 removed',
      'Run the suite· exit 1',
    ]);
    expect(rows[4]?.querySelector('[data-failed]')).not.toBeNull();
    // One line each, as tall as the mock's.
    for (const row of rows) expect(row.getBoundingClientRect().height).toBeLessThanOrEqual(28);
    // The heading is no step of the list, and names it.
    expect(summary.closest('li')?.getAttribute('role')).toBe('none');
    expect(summary.getAttribute('aria-controls')).toBe(list?.id);
  });

  it('says how many of its steps failed, whatever the setting', async () => {
    for (const toolCallVisibility of ['showAll', 'hideSuccessful'] as const) {
      const { container } = await draw(
        threadOf(
          [
            answer('say', 'Looking.'),
            command('one', 'pnpm test', { status: 'failed', exitCode: 1 }),
            command('two', 'pnpm lint', { status: 'failed', exitCode: 2 }),
            command('three', 'ls'),
            question('asks', null),
          ],
          RUNNING,
        ),
        { status: 'live', toolCallVisibility },
      );
      const said = [...container.querySelectorAll('.cui-log-outcome[data-failed]')].map(
        ({ textContent }) => textContent,
      );
      expect([toolCallVisibility, ...said]).toEqual([toolCallVisibility, '· 2 failed']);
      forgetLogStates();
    }
  });

  it('cuts a long label short on the line, never in its name', async () => {
    const words = 'Read the failure text builder and every one of its callers. '.repeat(6).trim();
    const { container } = await render(
      <div style={{ width: 360, height: 600 }}>
        <ConversationTimeline projection={rowsOf(command('long', 'ls', { title: words }))} />
      </div>,
    );
    await frames();
    const label = container.querySelector<HTMLElement>('.cui-log-label');
    expect(label?.textContent).toBe(words);
    expect(label?.scrollWidth).toBeGreaterThan(label?.clientWidth ?? 0);
    const list = container.querySelector<HTMLElement>('.cui-timeline');
    expect(list?.scrollWidth).toBe(list?.clientWidth);
  });

  it('shows its time on hover, and with the keyboard on it', async () => {
    const { container } = await draw(rowsOf(command('one', 'ls')));
    const row = line(container, 'ls');
    const time = row.querySelector<HTMLElement>('time');
    expect(time && getComputedStyle(time).display).toBe('none');
    expect(row.getAttribute('aria-description')).toBe(time?.textContent);
    await userEvent.hover(row);
    expect(time && getComputedStyle(time).display).not.toBe('none');
    await userEvent.unhover(row);
    await userEvent.tab();
    expect(document.activeElement).toBe(row);
    expect(time && getComputedStyle(time).display).not.toBe('none');
  });

  it('scrolls in a box of its own, and follows new rows at its end', async () => {
    const many = (count: number, last: 'running' | 'completed' = 'running') =>
      threadOf(
        [
          prompt('ask', 'Fix it.'),
          ...Array.from({ length: count }, (_, index) =>
            command(`c${index}`, `echo ${index}`, {
              status: index === count - 1 ? last : 'completed',
            }),
          ),
        ],
        RUNNING,
      );
    const { container, redraw } = await draw(many(60), { status: 'live' }, { height: 700 });
    await press(container, 'Ran 59 commands');
    const box = container.querySelector<HTMLElement>('.cui-log-steps');
    if (box === null) throw new Error('The group has no box');
    expect(box.clientHeight).toBeLessThanOrEqual(288);
    expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
    // Opened where the agent is, so at its end.
    const fromEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight;
    expect(fromEnd()).toBeLessThanOrEqual(2);
    await redraw(many(64));
    expect(fromEnd()).toBeLessThanOrEqual(2);
    // Scrolled up, it stays.
    await act(async () => {
      box.scrollTop = 0;
      box.dispatchEvent(new Event('scroll'));
    });
    await redraw(many(70));
    expect(box.scrollTop).toBe(0);
    // An opened row's height is added to the box's.
    const before = box.clientHeight;
    await act(async () => box.querySelector<HTMLButtonElement>('button')?.click());
    await frames();
    expect(box.clientHeight).toBeGreaterThan(before + 20);
  });

  it('fades where its box, and a long output, cut something off', async () => {
    const { container } = await draw(
      rowsOf(command('run', 'seq 80', { output: 'line\n'.repeat(80) })),
    );
    await press(container, 'seq 80');
    const output = container.querySelector<HTMLElement>('.cui-log-output');
    const steps = threadOf(
      [
        answer('say', 'Looking.'),
        ...Array.from({ length: 60 }, (_, index) => command(`c${index}`, `echo ${index}`)),
        question('asks', null),
      ],
      RUNNING,
    );
    const group = await draw(steps, { status: 'live' });
    await press(group.container, 'Ran 60 commands');
    const box = group.container.querySelector<HTMLElement>('.cui-log-steps');
    for (const element of [output, box]) {
      if (element === null) throw new Error('It is not drawn.');
      const to = async (top: number) => {
        await act(async () => {
          element.scrollTop = top;
        });
        await frames(4);
        return [element.hasAttribute('data-cut-above'), element.hasAttribute('data-cut-below')];
      };
      expect(await to(0)).toEqual([false, true]);
      expect(getComputedStyle(element).maskImage).toContain('linear-gradient');
      expect(await to(200)).toEqual([true, true]);
      expect(await to(1_000_000)).toEqual([true, false]);
    }
    await group.redraw(threadOf([answer('say', 'Looking.'), command('a', 'ls')], RUNNING));
    await press(group.container, 'ls');
    expect(group.container.querySelector('[data-cut-above], [data-cut-below]')).toBeNull();
  });

  it('draws the rows near its box alone, with the opened ones, however many there are', async () => {
    const count = 2000;
    const { source } = sourceOf();
    const thread_ = threadOf(
      [
        answer('say', 'Looking.'),
        ...Array.from({ length: count }, (_, index) => command(`c${index}`, `echo ${index}`)),
        question('asks', null),
      ],
      RUNNING,
    );
    const { container } = await draw(
      thread_,
      { status: 'live', itemSource: source },
      { height: 700 },
    );
    await press(container, `Ran ${count} commands`);
    const box = container.querySelector<HTMLElement>('ul.cui-log-steps');
    if (box === null) throw new Error('The group has no box');
    const rows = () => [...box.querySelectorAll<HTMLElement>(':scope > li')];
    const scroll = async (top: number) => {
      await act(async () => {
        box.scrollTop = top;
        box.dispatchEvent(new Event('scroll'));
      });
      await frames(4);
    };
    /** The places of the rows drawn, and the labels of those in sight. */
    const places = () => rows().map((row) => Number(row.getAttribute('aria-posinset')));
    const inSight = () => {
      const view = box.getBoundingClientRect();
      return rows()
        .filter((row) => {
          const { top, bottom } = row.getBoundingClientRect();
          return top >= view.top - 1 && bottom <= view.bottom + 1;
        })
        .map((row) => row.querySelector('.cui-log-label')?.textContent);
    };
    expect(rows().length).toBeLessThan(50);
    // A screen reader hears how many there are, and which each is.
    expect(new Set(rows().map((row) => row.getAttribute('aria-setsize')))).toEqual(
      new Set([String(count)]),
    );
    expect(places()).toEqual([...places()].sort((one, other) => one - other));
    expect(inSight()[0]).toBe('echo 0');
    const rowHeight = rows()[0]?.getBoundingClientRect().height ?? 0;
    expect(Math.abs(box.scrollHeight - count * rowHeight)).toBeLessThan(60);

    // One opened keeps what it shows out of sight, and the box as tall as with it.
    await press(container, 'echo 3');
    const opened = box.querySelector('.cui-log-body');
    const height = box.clientHeight;
    expect(opened).not.toBeNull();
    await scroll(30_000);
    expect(inSight().length).toBeGreaterThan(5);
    expect(box.querySelector('.cui-log-body')).toBe(opened);
    expect(box.clientHeight).toBe(height);
    expect(rows().length).toBeLessThan(60);
    expect(places()[0]).toBe(4);
    expect(places()).toEqual([...places()].sort((one, other) => one - other));
    await scroll(0);
    expect(inSight()[0]).toBe('echo 0');
    expect(box.querySelector('.cui-log-body')).toBe(opened);

    // The keyboard goes row by row, past what was drawn at first, and keeps its row as they scroll.
    line(container, 'echo 10').focus();
    for (let index = 11; index < 60; index += 1) await userEvent.keyboard('{Tab}');
    expect(document.activeElement?.textContent).toContain('echo 59');
    const focused = document.activeElement;
    await scroll(40_000);
    expect(document.activeElement).toBe(focused);
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('stays open as rows scroll out and back, and when the pane is drawn again', async () => {
    const long = [
      command('top', 'ls', { title: 'The first step' }),
      ...Array.from({ length: 60 }, (_, index) =>
        answer(`a${index}`, `Words ${index}. `.repeat(40)),
      ),
      failure('broke'),
    ];
    const thread_ = threadOf(long, FAILED);
    const { container, redraw } = await draw(thread_);
    const scroller = container.querySelector<HTMLElement>('.cui-timeline');
    const scroll = async (top: number) => {
      await act(async () => {
        if (scroller !== null) scroller.scrollTop = top;
      });
      await frames(8);
    };
    await scroll(0);
    await press(container, 'The first step');
    expect(container.textContent).toContain(NOT_KEPT_WORDS);
    await scroll(20_000);
    expect(container.textContent).not.toContain('The first step');
    await scroll(0);
    expect(container.textContent).toContain(NOT_KEPT_WORDS);
    await redraw(thread_, { key: 'another pane' } as Props);
    await act(async () => {
      const list = container.querySelector<HTMLElement>('.cui-timeline');
      if (list !== null) list.scrollTop = 0;
    });
    await frames(8);
    expect(container.textContent).toContain(NOT_KEPT_WORDS);
  });

  describe('that the person opens', () => {
    const words = Array.from({ length: 12 }, (_, index) =>
      answer(`w${index}`, 'Words. '.repeat(60)),
    );
    const last = threadOf(
      [...words, command('last', 'seq 80', { output: 'line\n'.repeat(80) }), failure('broke')],
      FAILED,
    );
    const box = (element: Element | null | undefined) => {
      if (element == null) throw new Error('It is not drawn.');
      return element.getBoundingClientRect();
    };

    it('shows what it opens, as far as it fits, with its own line in sight', async () => {
      for (const height of [600, 150]) {
        const { container } = await draw(last, {}, { height });
        const view = () => box(container.querySelector('.cui-timeline'));
        const before = box(line(container, 'seq 80')).top;
        expect(before).toBeGreaterThan(view().top);
        await press(container, 'seq 80');
        await frames(12);
        const row = box(line(container, 'seq 80'));
        const body = box(container.querySelector('.cui-log-body'));
        expect(row.top).toBeGreaterThanOrEqual(view().top);
        expect(row.top).toBeLessThan(before);
        // All of it where there is room, else its line at the top and as much as fits under it.
        if (height === 600) expect(body.bottom).toBeLessThanOrEqual(view().bottom);
        else expect(row.top - view().top).toBeLessThan(2);
        await press(container, 'seq 80');
        forgetLogStates();
      }
    });

    it('brings what comes next into sight, until the person scrolls', async () => {
      const { source, print } = sourceOf();
      const { container } = await draw(
        threadOf([...words, command('run', 'seq 80'), failure('broke')], FAILED),
        { itemSource: source },
        { height: 400 },
      );
      const scroller = container.querySelector<HTMLElement>('.cui-timeline');
      if (scroller === null) throw new Error('No timeline');
      await press(container, 'seq 80');
      await frames(8);
      // What comes a moment later is brought into sight too.
      await print('run', 'line\n'.repeat(10));
      await frames(8);
      const body = () => box(container.querySelector('.cui-log-body'));
      expect(body().bottom).toBeLessThanOrEqual(box(scroller).bottom);
      // The person scrolls away: nothing pulls them back.
      await act(async () => {
        scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true }));
        scroller.scrollTop -= 40;
      });
      await frames(4);
      const top = scroller.scrollTop;
      await print('run', 'line\n'.repeat(10));
      await frames(8);
      expect(scroller.scrollTop).toBe(top);
    });

    it('stays where it was pressed when all of it is in sight', async () => {
      const { container } = await draw(
        threadOf([command('first', 'ls', { output: 'a' }), ...words, failure('broke')], FAILED),
      );
      const scroller = container.querySelector<HTMLElement>('.cui-timeline');
      if (scroller === null) throw new Error('No timeline');
      await act(async () => {
        scroller.scrollTop = 0;
      });
      await frames(8);
      const top = box(line(container, 'ls')).top;
      await press(container, 'ls');
      await frames(12);
      expect(Math.abs(box(line(container, 'ls')).top - top)).toBeLessThanOrEqual(1);
      expect(scroller.scrollTop).toBe(0);
    });
  });
});

describe('what an opened row reads', () => {
  it('is nothing while it is closed, a command’s output while it is open, and no more once it closes', async () => {
    const { source, asked, followed, stopped, print } = sourceOf();
    const { container } = await draw(rowsOf(command('run', 'pnpm test')), { itemSource: source });
    expect([asked, followed]).toEqual([[], []]);
    await press(container, 'pnpm test');
    expect(followed).toEqual(['run']);
    expect(container.textContent).toContain('Loading…');
    await print('run', '\u001B[32m✓ passed\u001B[0m\n');
    expect(container.querySelector('.cui-log-output')?.textContent).toContain('✓ passed');
    expect(stopped).toEqual([]);
    await press(container, 'pnpm test');
    expect(stopped).toEqual(['run']);
    expect(container.querySelector('.cui-log-output')).toBeNull();
    expect(asked).toEqual([]);
  });

  it('stops with the pane', async () => {
    const { source, stopped } = sourceOf();
    const { container, redraw } = await draw(rowsOf(command('run', 'ls')), { itemSource: source });
    await press(container, 'ls');
    await redraw(threadOf([]));
    expect(stopped).toEqual(['run']);
  });

  it('is drawn in its own colours, as text, in both appearances', async () => {
    const colours: string[] = [];
    for (const appearance of ['light', 'dark'] as const) {
      // Both panes show one thread, and what is open in it is the same in both.
      forgetLogStates();
      const { source, print } = sourceOf();
      const { container } = await draw(
        rowsOf(command('run', 'ls')),
        { itemSource: source },
        { appearance },
      );
      await press(container, 'ls');
      await print(
        'run',
        '\u001B[31mred\u001B[0m <img src=x onerror="globalThis.__pwned = 1">',
        false,
      );
      const output = container.querySelector('.cui-log-output');
      const span = output?.querySelector('span');
      expect(span?.textContent).toBe('red');
      colours.push(span === null || span === undefined ? '' : getComputedStyle(span).color);
      expect(output?.textContent).toContain('<img src=x');
      expect(output?.querySelector('img')).toBeNull();
    }
    expect(colours[0]).not.toBe(colours[1]);
    expect(colours).not.toContain('');
  });

  it('is under its command in colour, which stays as the output comes', async () => {
    const { source, print } = sourceOf();
    const { container } = await draw(
      threadOf(
        [prompt('ask', 'Fix it.'), command('a', 'pnpm test "$NAME" # all', { status: 'running' })],
        RUNNING,
      ),
      { itemSource: source, status: 'live' },
    );
    await press(container, 'pnpm test');
    const coloured = () => container.querySelector('.cui-log-code .cui-code-function');
    await expect.poll(coloured, { timeout: 30_000 }).not.toBeNull();
    const first = coloured();
    expect(first?.textContent).toContain('pnpm');
    expect(container.querySelector('.cui-log-code')?.textContent).toBe('pnpm test "$NAME" # all');
    for (const text of ['one\n', 'two\n', '{"three": 3}\n']) await print('a', text);
    expect(container.querySelector('.cui-log-output')?.textContent).toContain('two');
    expect(coloured()).toBe(first);
  });

  it('follows its end while the person is there', async () => {
    const { source, print } = sourceOf();
    const thread_ = threadOf(
      [prompt('ask', 'Go.'), command('run', 'pnpm test', { status: 'running' })],
      RUNNING,
    );
    const { container } = await draw(thread_, { itemSource: source, status: 'live' });
    await press(container, 'pnpm test');
    expect(container.textContent).toContain('Loading…');
    await print('run', 'a line\n'.repeat(100));
    const output = container.querySelector<HTMLElement>('.cui-log-output');
    if (output === null) throw new Error('The command has no output');
    const fromEnd = () => output.scrollHeight - output.scrollTop - output.clientHeight;
    expect(output.scrollHeight).toBeGreaterThan(output.clientHeight);
    expect(fromEnd()).toBeLessThanOrEqual(2);
    await print('run', 'more\n'.repeat(20));
    expect(fromEnd()).toBeLessThanOrEqual(2);
    await act(async () => {
      output.scrollTop = 0;
      output.dispatchEvent(new Event('scroll'));
    });
    await print('run', 'more\n'.repeat(20));
    expect(output.scrollTop).toBe(0);
  });

  it('says when there was none, when it cannot be read, and when it is gone', async () => {
    const { source, print, senders } = sourceOf({ gone: null });
    const thread_ = rowsOf(
      command('silent', 'true'),
      command('broken', 'false-start'),
      tool('gone', 'lookup', { id: 1 }),
      tool('unreadable', 'look-again', { id: 2 }),
    );
    const { container } = await draw(thread_, { itemSource: source });
    for (const words of ['true', 'false-start', 'Lookup', 'look-again']) {
      await press(container, words);
    }
    await print('silent', '', false);
    await act(async () => senders.get('broken')?.({ error: 'the host is gone.' }));
    await frames();
    expect(container.textContent).toContain('No output.');
    expect(container.textContent).toContain('Could not load this: the host is gone.');
    expect(container.textContent).toContain('This is no longer available.');
    expect(container.textContent).toContain('Could not load this: The host is restarting.');
  });

  it('is read once more when the person asks, or opens the row again', async () => {
    const items: Record<string, Partial<OrchestrationV2TurnItem> | null> = {};
    const { source, asked, followed, print, senders } = sourceOf(items);
    const { container } = await draw(
      rowsOf(command('run', 'ls'), tool('call', 'lookup', { id: 1 })),
      { itemSource: source },
    );
    const tryAgain = async () => {
      const retry = [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent === TRY_AGAIN,
      );
      await act(async () => retry?.click());
      await frames();
    };
    // The host is not there: the row says so, and asks again only when told to.
    await press(container, 'Lookup');
    await frames();
    expect(container.textContent).toContain('The host is restarting.');
    expect(asked).toEqual(['call']);
    await tryAgain();
    expect(asked).toEqual(['call', 'call']);
    expect(container.textContent).toContain('The host is restarting.');
    // It is back.
    items.call = { ...tool('call', 'lookup', { id: 1 }), outputOmitted: false, output: 'found it' };
    await press(container, 'Lookup');
    await press(container, 'Lookup');
    await expect.poll(() => container.textContent).toContain('found it');
    expect(asked).toEqual(['call', 'call', 'call']);
    expect(container.textContent).not.toContain(TRY_AGAIN);

    await press(container, 'ls');
    await act(async () => senders.get('run')?.({ error: 'the host is gone.' }));
    await frames();
    await tryAgain();
    expect(followed).toEqual(['run', 'run']);
    expect(container.textContent).not.toContain('the host is gone.');
    await print('run', 'a.ts', false);
    expect(container.textContent).toContain('a.ts');
  });

  it('keeps the output that came before it failed, with the failure under it', async () => {
    const { source, print, senders } = sourceOf();
    const { container } = await draw(
      threadOf([prompt('ask', 'Go.'), command('run', 'pnpm test', { status: 'running' })], RUNNING),
      { itemSource: source, status: 'live' },
    );
    await press(container, 'pnpm test');
    await print('run', 'ok 1 - starts');
    await act(async () => senders.get('run')?.({ error: 'the connection closed.' }));
    await frames();
    expect(container.querySelector('.cui-log-output')?.textContent).toContain('ok 1 - starts');
    expect(container.textContent).toContain('Could not load this: the connection closed.');
    expect(container.textContent).toContain(TRY_AGAIN);
  });

  it('is not asked for again once its final output came', async () => {
    const { source, followed, stopped, print } = sourceOf();
    const { container, redraw } = await draw(
      threadOf([prompt('ask', 'Go.'), command('run', 'ls', { status: 'running' })], RUNNING),
      { itemSource: source, status: 'live' },
    );
    await press(container, 'ls');
    await print('run', 'a.ts', false);
    expect(stopped).toEqual(['run']);
    // The item ends after its output did, and the row is closed and opened again.
    await redraw(threadOf([prompt('ask', 'Go.'), command('run', 'ls'), failure('broke')], FAILED));
    await press(container, 'ls');
    await press(container, 'ls');
    expect(container.textContent).toContain('a.ts');
    expect(followed).toEqual(['run']);
  });

  it('says the result of a call whose command goes on, quiet or not, and never that it loads', async () => {
    const { source, print } = sourceOf();
    const { container } = await draw(rowsOf(command('run', 'pnpm dev')), { itemSource: source });
    await press(container, 'pnpm dev');
    // The call is over and its command goes on: its host says the result, then nothing for a while.
    await print('run', 'Command running in background with ID: bash-1.\n');
    const output = () => container.querySelector('.cui-log-output')?.textContent;
    expect(output()).toContain('Command running in background');
    expect(container.textContent).not.toContain('Loading…');
    await print('run', 'ready\n');
    expect(output()).toContain('ready');
    expect(container.textContent).not.toContain('Loading…');
  });

  it('is the item, once, when the app follows no output, and only after the command ended', async () => {
    const whole = { ...command('run', 'ls'), outputOmitted: false, output: 'a.ts\nb.ts' };
    const { source, asked } = sourceOf({ run: whole });
    const { item } = source;
    const running = threadOf(
      [prompt('ask', 'Go.'), command('run', 'ls', { status: 'running' })],
      RUNNING,
    );
    const { container, redraw } = await draw(running, { itemSource: { item }, status: 'live' });
    await press(container, 'ls');
    expect(container.textContent).toMatch(/Running for [^.]+\./u);
    expect(asked).toEqual([]);
    await redraw(threadOf([prompt('ask', 'Go.'), command('run', 'ls'), failure('broke')], FAILED));
    await expect.poll(() => container.textContent).toContain('b.ts');
    expect(asked).toEqual(['run']);
    await press(container, 'ls');
    await press(container, 'ls');
    expect(container.textContent).toContain('b.ts');
    expect(asked).toEqual(['run']);
  });

  it('is not kept with a stored record, which only an opened row says', async () => {
    const thread_ = rowsOf(command('run', 'ls'), tool('call', 'lookup', { id: 1 }));
    const { container } = await draw(thread_);
    expect(container.textContent).not.toContain(NOT_KEPT_WORDS);
    await press(container, 'ls');
    expect(container.textContent).toContain(NOT_KEPT_WORDS);
    // The command itself is there all the same.
    expect(container.querySelector('.cui-log-code')?.textContent).toBe('ls');
  });

  it('is an edit’s change, with a way to the app’s own view of it where there is one', async () => {
    const diffStr = '@@ -1,2 +1,2 @@\n a\n-<b>old</b>\n+<b>new</b>\n';
    const item = edit('change', `${WORKSPACE_ROOT}/src/clock.ts`);
    const { source, asked } = sourceOf({ change: { ...item, diffStr } });
    const onOpenFileChange = vi.fn();
    const { container, redraw } = await draw(rowsOf(item), {
      itemSource: source,
      onOpenFileChange,
    });
    await press(container, 'Edited src/clock.ts');
    await expect.poll(() => container.querySelector('.cui-log-diff')?.textContent).toContain('new');
    expect(asked).toEqual(['change']);
    const kinds = [...container.querySelectorAll('.cui-log-diff-line')].map((each) =>
      each.getAttribute('data-kind'),
    );
    expect(kinds).toEqual(['hunk', 'context', 'remove', 'add']);
    expect(container.querySelector('.cui-log-diff b')).toBeNull();
    const toChanges = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Open in Changes',
    );
    await act(async () => toChanges?.click());
    expect(onOpenFileChange).toHaveBeenCalledWith({
      threadId: item.threadId,
      itemId: item.id,
      path: `${WORKSPACE_ROOT}/src/clock.ts`,
    });
    await redraw(rowsOf(item), { onOpenFileChange: undefined });
    expect(container.textContent).not.toContain('Open in Changes');
  });

  it('is as much of a huge change as a page can draw, and says what is left out', async () => {
    const item = edit('change', `${WORKSPACE_ROOT}/dist/app.js`);
    const diffStr = `@@ -1,2 +1,2 @@\n-${'x'.repeat(3_000_000)}\n+${'y'.repeat(3_000_000)}\n`;
    const { source } = sourceOf({ change: { ...item, diffStr } });
    const { container } = await draw(rowsOf(item), { itemSource: source });
    await press(container, 'Edited dist/app.js');
    await expect
      .poll(() => container.querySelector('.cui-log-diff')?.textContent)
      .toContain('… 2 long lines cut short');
    expect(container.querySelector('.cui-log-diff')?.textContent?.length).toBeLessThan(10_000);
  });

  it('draws a file and a match that come twice, each once', async () => {
    const problems = vi.spyOn(console, 'error').mockImplementation(() => {});
    const change = edit('change', `${WORKSPACE_ROOT}/src/a.ts`);
    const search: OrchestrationV2TurnItem = {
      ...command('search', 'clock'),
      type: 'file_search',
      pattern: 'clock',
      results: [
        { fileName: 'src/a.ts', line: 3, column: 1, preview: 'clock' },
        { fileName: 'src/a.ts', line: 3, column: 1, preview: 'clock' },
      ],
    };
    const path = `${WORKSPACE_ROOT}/src/a.ts`;
    const { container } = await draw(
      rowsOf({ ...change, changes: [0, 1].map(() => ({ path, operation: 'update' })) }, search),
    );
    await press(container, 'Edited');
    await press(container, 'Searched');
    const said = problems.mock.calls.map(([words]) => String(words));
    problems.mockRestore();
    expect(container.querySelectorAll('.cui-log-files > li')).toHaveLength(2);
    expect(container.querySelectorAll('.cui-log-matches > div')).toHaveLength(2);
    expect(said.filter((words) => words.includes('same key'))).toEqual([]);
  });

  it('is a tool’s input and result', async () => {
    const call = tool('call', 'sprocket.lookup_ticket', { ticket: 'CAT-42', full: true });
    const { source } = sourceOf({
      call: { ...call, outputOmitted: false, output: 'CAT-42: <i>flaky</i>' },
    });
    const { container } = await draw(rowsOf(call), { itemSource: source });
    await press(container, 'sprocket.lookup_ticket');
    const args = container.querySelector('.cui-log-args');
    expect(args?.textContent).toBe('ticketCAT-42fulltrue');
    await expect
      .poll(() => container.querySelector('.cui-log-output')?.textContent)
      .toBe('CAT-42: <i>flaky</i>');
    expect(container.querySelector('.cui-log-output i')).toBeNull();
  });

  it('is a thought, and a subagent’s task and answer, as Markdown', async () => {
    const thread_ = rowsOf(
      thought('why', 'The **timer** is the suspect.\n\n<script>globalThis.__pwned = 1</script>'),
      subagent('child', 'Subagent: Find timers', { result: 'Two tests **sleep**.' }),
    );
    const { container } = await draw(thread_);
    await press(container, 'The timer is the suspect.');
    // Its line says the same words open as it did closed.
    expect(line(container, 'The timer is the suspect.')).toBeDefined();
    expect(container.querySelector('.cui-log-prose strong')?.textContent).toBe('timer');
    expect(container.querySelector('script')).toBeNull();
    await press(container, 'Find timers');
    expect(container.textContent).toContain('Its task');
    expect(container.textContent).toContain('Its answer');
    expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('is the whole of an answered question', async () => {
    const { container } = await draw(threadOf([question('asked', 'Only catalog-portal')]));
    const asked = line(container, 'Change only catalog-portal, or its shared helpers too?');
    expect(asked.textContent).toContain('Only catalog-portal');
    await press(container, 'Change only');
    expect(container.querySelector('.cui-log-answer')?.textContent).toBe('Only catalog-portal');
  });
});

describe('a turn under way', () => {
  const asked = prompt('ask', 'Fix it.');
  const doing = (id: string, title: string, status: 'running' | 'completed') =>
    command(id, 'ls', { title, status });

  it('shimmers on the step it is on, under the thought it came from', async () => {
    const thread_ = threadOf(
      [asked, thought('why', 'The timer waits. So.'), doing('a', 'Read the clock', 'running')],
      RUNNING,
    );
    const { container } = await draw(thread_, { status: 'live' });
    const [above, live] = [line(container, 'The timer waits.'), line(container, 'Read the clock')];
    expect(above.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      live.getBoundingClientRect().top,
    );
    const shimmer = live.querySelector<HTMLElement>('.cui-log-shimmer');
    expect(shimmer?.textContent).toBe('Read the clock');
    expect(shimmer && getComputedStyle(shimmer).animationName).toBe('cui-log-shimmer');
    // Each is a row of its own, opened or not.
    await press(container, 'Read the clock');
    expect(container.querySelectorAll('.cui-log-step')).toHaveLength(2);
  });

  it('says how long it works, by the second, and draws nothing else again', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime('2026-11-28T10:04:12.000Z');
    const thread_ = threadOf(
      [asked, answer('said', 'Looking.')],
      [run(RUN_1, 'running', { from: 0 })],
    );
    const { container } = await draw(thread_, { status: 'live' });
    const words = () => container.querySelector('.cui-log-turn')?.textContent;
    expect(words()).toBe('Working for 4m 12s');
    const changed: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { target } of records) {
        const around = target instanceof Element ? target : target.parentElement;
        changed.push(around?.closest('.cui-log-turn') === null ? 'elsewhere' : 'the line');
      }
    });
    observer.observe(container, { subtree: true, childList: true, characterData: true });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    await frames();
    vi.useRealTimers();
    expect(words()).toBe('Working for 4m 13s');
    observer.disconnect();
    expect(new Set(changed)).toEqual(new Set(['the line']));
  });

  it('draws no other row again as its words come', async () => {
    const thread_ = threadOf(
      [
        asked,
        command('a', 'git status', { at: 1 }),
        answer('b', 'Looking.', { at: 2 }),
        command('c', 'pnpm test', { at: 3 }),
        command('d', 'pnpm lint', { at: 4 }),
        answer('e', 'It', { at: 5, streaming: true, status: 'running' }),
      ],
      RUNNING,
    );
    const { container, redraw } = await draw(thread_, { status: 'live' });
    // Every line of the log reads its time as it is drawn.
    const parse = vi.spyOn(Date, 'parse');
    const items = [...thread_.visibleTurnItems];
    const last = items.pop();
    for (const text of ['It is', 'It is the clock.']) {
      if (last?.item.type !== 'assistant_message') throw new Error('The answer is last.');
      await redraw({
        ...thread_,
        visibleTurnItems: [...items, { ...last, item: { ...last.item, text } }],
      });
    }
    const read = parse.mock.calls.map(([time]) => time);
    parse.mockRestore();
    expect(container.textContent).toContain('It is the clock.');
    for (const second of [1, 3, 4]) {
      expect(read).not.toContain(`2026-11-28T10:00:0${second}.000Z`);
    }
  });

  it('never draws a step again as another element while it streams', async () => {
    const { container, redraw } = await draw(
      threadOf([asked, doing('a', 'Step one', 'running')], RUNNING),
      { status: 'live' },
    );
    const row = () => container.querySelector('[data-entry-kind="work"]');
    const turn = () => container.querySelector('.cui-timeline-row[data-index="1"]');
    const [workRow, turnRow] = [row(), turn()];
    await redraw(
      threadOf(
        [asked, doing('a', 'Step one', 'completed'), doing('b', 'Step two', 'running')],
        RUNNING,
      ),
    );
    expect(row()).toBe(workRow);
    await redraw(
      threadOf(
        [
          asked,
          doing('a', 'Step one', 'completed'),
          doing('b', 'Step two', 'completed'),
          answer('end', 'Done.'),
        ],
        RUNNING,
      ),
    );
    expect(row()).toBe(workRow);
    expect(line(container, 'Ran 2 commands')).toBeDefined();
    await redraw(
      threadOf(
        [
          asked,
          doing('a', 'Step one', 'completed'),
          doing('b', 'Step two', 'completed'),
          answer('end', 'Done.'),
        ],
        [run(RUN_1, 'completed', { to: 760 })],
      ),
    );
    // "Working for" became "Worked for" in place.
    expect(turn()).toBe(turnRow);
    expect(turnRow?.textContent).toContain('Worked for 12m 40s');
  });

  it('keeps a row as the person opened it, as others join it and its group ends', async () => {
    const { source } = sourceOf();
    const { container, redraw } = await draw(
      threadOf([asked, doing('a', 'Step one', 'running')], RUNNING),
      { status: 'live', itemSource: source },
    );
    const head = line(container, 'Step one');
    head.focus();
    await press(container, 'Step one');
    const body = container.querySelector('.cui-log-body');
    const code = container.querySelector('.cui-log-code');
    expect(code).not.toBeNull();
    const same = (inGroup: boolean) => {
      // What it shows is the very elements that were there, its line keeps the keyboard, and it
      // stands in a list once it is one of several.
      expect(container.querySelector('.cui-log-body')).toBe(body);
      expect(container.querySelector('.cui-log-code')).toBe(code);
      expect(document.activeElement).toBe(head);
      expect(container.querySelector('ul[aria-label="Steps"] .cui-log-code') !== null).toBe(
        inGroup,
      );
    };
    same(false);
    // Another joins it: a live group.
    await redraw(
      threadOf(
        [asked, doing('a', 'Step one', 'completed'), doing('b', 'Step two', 'running')],
        RUNNING,
      ),
    );
    same(true);
    expect(line(container, 'Step one')).toBe(head);
    // The agent says something: what is open stays as it is.
    await redraw(
      threadOf(
        [
          asked,
          doing('a', 'Step one', 'completed'),
          doing('b', 'Step two', 'completed'),
          answer('end', 'Done.', { streaming: true, status: 'running' }),
        ],
        RUNNING,
      ),
    );
    same(true);
    expect(line(container, 'Step one')).toBe(head);
  });

  describe('that ends with a row open', () => {
    const steps = (end: 'running' | 'completed') =>
      threadOf(
        [
          asked,
          doing('a', 'Step one', 'completed'),
          doing('b', 'Step two', 'completed'),
          answer('end', 'Done.', {
            at: 700,
            streaming: end === 'running',
            status: end,
          }),
        ],
        [run(RUN_1, end, { to: end === 'running' ? null : 760 })],
      );
    const fold = (container: HTMLElement) =>
      container.querySelector<HTMLButtonElement>('.cui-log-turn-button');

    it('stays as it is, until the person folds it by its line', async () => {
      const { source } = sourceOf();
      const { container, redraw } = await draw(steps('running'), {
        status: 'live',
        itemSource: source,
      });
      await press(container, 'Ran 2 commands');
      await press(container, 'Step one');
      const body = container.querySelector('.cui-log-body');
      await redraw(steps('completed'), { status: 'live', itemSource: source });
      expect(fold(container)?.textContent).toContain('Worked for');
      expect(fold(container)?.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('.cui-log-body')).toBe(body);
      // Closing what was open folds nothing away.
      await press(container, 'Step one');
      await press(container, 'Ran 2 commands');
      expect(container.textContent).toContain('Ran 2 commands');
      // Its line does, and it opens by its line alone from then on.
      await act(async () => fold(container)?.click());
      await frames();
      expect(fold(container)?.getAttribute('aria-expanded')).toBe('false');
      expect(container.textContent).not.toContain('Ran 2 commands');
      await redraw(steps('completed'), {
        status: 'live',
        itemSource: source,
        key: 'again',
      } as Props);
      expect(fold(container)?.getAttribute('aria-expanded')).toBe('false');
    });

    it('folds away when what was open was closed again, or opened once it was over', async () => {
      const { container, redraw } = await draw(steps('running'), { status: 'live' });
      await press(container, 'Ran 2 commands');
      await press(container, 'Ran 2 commands');
      await redraw(steps('completed'), { status: 'live' });
      expect(fold(container)?.getAttribute('aria-expanded')).toBe('false');
      // A row opened in a turn that is over keeps nothing open.
      await act(async () => fold(container)?.click());
      await frames();
      await press(container, 'Ran 2 commands');
      await act(async () => fold(container)?.click());
      await frames();
      await redraw(steps('completed'), { status: 'live', key: 'again' } as Props);
      expect(fold(container)?.getAttribute('aria-expanded')).toBe('false');
    });
  });

  it('hides the steps the person’s setting hides', async () => {
    const thread_ = threadOf([asked, doing('a', 'Step one', 'running')], RUNNING);
    const { container, redraw } = await draw(thread_, {
      status: 'live',
      toolCallVisibility: 'hideAll',
    });
    expect(container.textContent).not.toContain('Step one');
    expect(container.textContent).toContain('Thinking');
    // Nor is one told to a screen reader.
    await redraw(
      threadOf(
        [asked, doing('a', 'Step one', 'completed'), doing('b', 'Step two', 'running')],
        RUNNING,
      ),
    );
    expect(container.querySelector('.cui-timeline-frame > [aria-live="polite"]')?.textContent).toBe(
      '',
    );
  });
});

describe('images', () => {
  const png = async (): Promise<Blob> => {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 20;
    return new Promise((resolve) =>
      canvas.toBlob((blob) => resolve(blob ?? new Blob()), 'image/png'),
    );
  };

  it('are drawn under their steps from URLs the view made, and opened in the lightbox', async () => {
    const made: string[] = [];
    const released: string[] = [];
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    const creating = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const url = create(blob);
      made.push(url);
      return url;
    });
    const revoking = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
      released.push(url);
      revoke(url);
    });
    const asked: string[] = [];
    const blob = await png();
    const itemSource: ConversationItemSource = {
      item: async () => null,
      image: async ({ itemId }) => {
        asked.push(itemId);
        if (itemId === 'markup') return new Blob(['<svg/>'], { type: 'image/svg+xml' });
        return itemId === 'missing' ? undefined : blob;
      },
    };
    const thread_ = threadOf(
      [
        prompt('ask', 'Look.'),
        readImage('one', '/tmp/shots/one.png'),
        readImage('missing', '/tmp/shots/missing.png'),
        readImage('markup', '/tmp/shots/markup.png'),
        readImage('opening', '/tmp/shots/opening.png', { status: 'running' }),
      ],
      RUNNING,
    );
    const { container, redraw } = await draw(thread_, { itemSource, status: 'live' });
    await expect.poll(() => container.querySelectorAll('.cui-log-image').length).toBe(1);
    // One that is still opened keeps its place, and is not asked for.
    await expect.poll(() => container.querySelectorAll('.cui-log-image-place').length).toBe(1);
    expect(asked.sort()).toEqual(['markup', 'missing', 'one']);
    const image = container.querySelector<HTMLImageElement>('.cui-log-image-drawn');
    expect(image?.src.startsWith('blob:')).toBe(true);
    expect(made).toContain(image?.src);
    await act(async () => container.querySelector<HTMLButtonElement>('.cui-log-image')?.click());
    await frames();
    expect(document.querySelector('.cui-lightbox-caption')?.textContent).toBe('one.png');
    await userEvent.keyboard('{Escape}');
    await frames();
    expect(document.querySelector('.cui-lightbox')).toBeNull();
    await redraw(threadOf([]));
    expect(released).toEqual(expect.arrayContaining(made));
    creating.mockRestore();
    revoking.mockRestore();
  });

  it('are read once each while their group grows, and one that failed again when asked', async () => {
    const asked: string[] = [];
    const blob = await png();
    let down = true;
    const itemSource: ConversationItemSource = {
      item: async () => null,
      image: async ({ itemId }) => {
        asked.push(itemId);
        if (itemId === 'image-0' && down) throw new Error('The host is restarting.');
        return blob;
      },
    };
    const groupOf = (count: number) =>
      threadOf(
        [
          prompt('ask', 'Look.'),
          ...Array.from({ length: count }, (_, index) =>
            readImage(`image-${index}`, `/tmp/shots/${index}.png`),
          ),
        ],
        RUNNING,
      );
    const { container, redraw } = await draw(groupOf(1), { itemSource, status: 'live' });
    for (const count of [10, 25, 40]) await redraw(groupOf(count), { itemSource, status: 'live' });
    await expect.poll(() => container.querySelectorAll('.cui-log-image').length).toBe(39);
    expect(asked).toHaveLength(40);
    const failed = container.querySelector<HTMLButtonElement>('button.cui-log-image-place');
    expect(failed?.getAttribute('aria-label')).toBe(`${TRY_AGAIN}: 0.png`);
    down = false;
    await act(async () => failed?.click());
    await expect.poll(() => container.querySelectorAll('.cui-log-image').length).toBe(40);
    expect(asked).toHaveLength(41);
  });

  it('are not drawn where the app reads none', async () => {
    const { container } = await draw(rowsOf(readImage('one', '/tmp/shots/one.png')));
    expect(container.querySelector('.cui-log-images')).toBeNull();
  });
});

describe('in the timeline', () => {
  it('is announced as before, an item at a time', async () => {
    const first = [prompt('ask', 'Fix it.')];
    const { container, redraw } = await draw(threadOf(first, RUNNING), { status: 'live' });
    const live = container.querySelector('.cui-timeline-frame > [aria-live="polite"]');
    await redraw(threadOf([...first, command('a', 'ls', { title: 'List the files' })], RUNNING));
    await expect.poll(() => live?.textContent).toBe('A command ran: List the files.');
    const rows = [...container.querySelectorAll('.cui-timeline-row')];
    expect(rows.map((row) => row.getAttribute('aria-posinset'))).toEqual(['1', '2', '3']);
    expect(rows.every((row) => row.getAttribute('aria-setsize') === '3')).toBe(true);
  });

  it('announces each sign-in of a group, whatever the setting', async () => {
    const one = notice('one', 'Sign in to Notion.', { server: 'notion' });
    const two = notice('two', 'Sign in to Miro.', { server: 'miro' });
    for (const toolCallVisibility of ['showAll', 'hideSuccessful', 'hideAll', 'zen'] as const) {
      const { container, redraw } = await draw(threadOf([prompt('ask', 'Go.'), one], RUNNING), {
        status: 'live',
        toolCallVisibility,
      });
      await redraw(threadOf([prompt('ask', 'Go.'), one, two], RUNNING), {
        status: 'live',
        toolCallVisibility,
      });
      const live = container.querySelector('.cui-timeline-frame > [aria-live="polite"]');
      expect([toolCallVisibility, live?.textContent]).toEqual([toolCallVisibility, 'A notice.']);
    }
  });

  it('has a copy button and a time under a turn’s last answer alone', async () => {
    const { container } = await draw(
      threadOf(
        [
          prompt('ask', 'Fix it.'),
          answer('first', 'Looking.', { at: 2 }),
          command('a', 'ls', { at: 4 }),
          answer('end', 'Fixed.', { at: 60 }),
        ],
        [run(RUN_1, 'completed', { from: 0, to: 60 })],
      ),
    );
    const metas = () =>
      [...container.querySelectorAll('.cui-assistant-message')].map(
        (message) =>
          `${message.textContent?.includes('Fixed.') === true ? 'last' : 'other'}: ${message.querySelector('.cui-msg-meta') === null ? 'no' : 'line'}`,
      );
    expect(metas()).toEqual(['last: line']);
    await press(container, 'Worked for');
    expect(metas()).toEqual(['other: no', 'last: line']);
  });

  it('has none while the turn runs', async () => {
    const { container } = await draw(
      threadOf([prompt('ask', 'Fix it.'), answer('first', 'Looking.')], RUNNING),
      { status: 'live' },
    );
    expect(container.querySelector('.cui-assistant-message .cui-msg-meta')).toBeNull();
  });

  it('keeps its column, the composer’s, when its scrollbar comes', async () => {
    // A scrollbar that takes room, as the desktop's does.
    const bars = document.createElement('style');
    bars.textContent = '::-webkit-scrollbar { width: 8px; height: 8px; }';
    document.head.append(bars);
    for (const width of [360, 780, 1200]) {
      const ui = (count: number) => (
        <div style={{ width, height: 500, display: 'flex', flexDirection: 'column' }}>
          <div style={{ flex: '1 1 auto', minHeight: 0 }}>
            <ConversationTimeline
              projection={rowsOf(
                ...Array.from({ length: count }, (_, index) => answer(`a${index}`, 'Words.')),
              )}
            />
          </div>
          <div className="consola-conversation cui-composer">
            <div className="cui-composer-form" data-testid="box" />
          </div>
        </div>
      );
      const { container, rerender } = await render(ui(1));
      await frames();
      const list = container.querySelector<HTMLElement>('.cui-timeline');
      const middle = (selector: string) => {
        const { left, right } = container.querySelector(selector)?.getBoundingClientRect() ?? {};
        return ((left ?? 0) + (right ?? 0)) / 2;
      };
      const before = middle('.cui-item');
      expect(list?.scrollHeight).toBe(list?.clientHeight);
      // Its room is there before it is: this page's own scrollbars are hidden.
      const room = () => (list?.offsetWidth ?? 0) - (list?.clientWidth ?? 0);
      const reserved = room();
      expect(reserved).toBe(16);
      await rerender(ui(60));
      await frames();
      expect(list?.scrollHeight).toBeGreaterThan(list?.clientHeight ?? 0);
      expect(room()).toBe(reserved);
      expect(middle('.cui-item')).toBe(before);
      expect(middle('.cui-item')).toBe(middle('[data-testid="box"]'));
      if (width === 360) {
        const of = (selector: string) =>
          container.querySelector(selector)?.getBoundingClientRect().width;
        expect(of('.cui-item')).toBe(of('[data-testid="box"]'));
      }
    }
    bars.remove();
  });

  it.each(['light', 'dark'] as const)('has words that stand out, in the %s', async (appearance) => {
    const colours = Array.from({ length: 16 }, (_, index) => {
      const code = index < 8 ? 30 + index : 82 + index;
      return `\u001b[${code}mcolour ${index}\u001b[0m \u001b[2;${code}mdimmed ${index}\u001b[0m`;
    });
    const output = ['plain', '\u001b[2mdimmed\u001b[0m', ...colours].join('\n');
    const change = edit('change', `${WORKSPACE_ROOT}/src/clock.ts`, { additions: 1, deletions: 1 });
    const items = [
      thought('why', 'The timer is the suspect. It waits.'),
      command('run', 'pnpm test', {
        output,
        exitCode: 1,
        status: 'failed',
        title: 'Run the suite',
      }),
      change,
      tool('call', 'lookup', { id: 1 }),
    ];
    const diffStr = '@@ -1,2 +1,2 @@ clock\n a\n-old\n+new\n';
    const { source } = sourceOf({
      change: { ...change, diffStr },
      run: command('run', 'pnpm test', { output }),
    });
    const { container, redraw } = await draw(
      rowsOf(...items),
      { itemSource: { item: source.item } },
      { appearance, height: 2000 },
    );
    for (const button of buttons(container)) {
      await act(async () => button.click());
      await frames();
    }
    for (const time of container.querySelectorAll<HTMLElement>('.cui-log-time')) {
      time.style.display = 'inline';
    }
    await frames(20);
    const rows = contrastOf(container);
    const said = rows.map(({ words }) => words);
    expect(said).toEqual(expect.arrayContaining(['dimmed', 'colour 3', '@@ -1,2 +1,2 @@ clock']));
    expect(rows.filter(({ ratio }) => ratio < 4.5)).toEqual([]);

    // A turn under way: the step it is on, its thought, how long it works, and a group it left.
    await redraw(
      threadOf(
        [
          prompt('ask', 'Fix it.'),
          command('a', 'ls', { status: 'failed', exitCode: 2 }),
          command('b', 'ls'),
          answer('said', 'Looking.'),
          thought('why', 'The timer waits. So.'),
          command('c', 'pnpm test', { status: 'running' }),
        ],
        RUNNING,
      ),
      { status: 'live', itemSource: undefined },
    );
    expect(contrastOf(container).filter(({ ratio }) => ratio < 4.5)).toEqual([]);
  });

  it('fits a narrow pane', async () => {
    const thread_ = threadOf(
      [
        prompt('ask', 'Fix it.'),
        edit('e', `${WORKSPACE_ROOT}/src/a/very/long/path/to/one/of/the/files.test.ts`),
        command('a', `cat ${'x'.repeat(300)}`, { output: 'y'.repeat(400) }),
        failure('broke'),
      ],
      FAILED,
    );
    const { container } = await render(
      <div style={{ width: 360, height: 600 }}>
        <ConversationTimeline projection={thread_} workspaceRoot={WORKSPACE_ROOT} />
      </div>,
    );
    await frames();
    await press(container, 'cat xxx');
    await press(container, 'Edited');
    const list = container.querySelector<HTMLElement>('.cui-timeline');
    expect(list?.scrollWidth).toBe(list?.clientWidth);
  });
});
