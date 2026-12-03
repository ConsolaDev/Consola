/**
 * What the person presses opens where it is: in a real page, the pressed line keeps its place, its
 * left edge, its words and its element, at the press and as the turn goes on.
 */
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import { act } from 'react';
import type { ComponentProps } from 'react';
import { page, userEvent } from 'vite-plus/test/browser';
import { describe, expect, it } from 'vite-plus/test';

import { frames, render } from '../testing/render.tsx';
import {
  answer,
  approval,
  command,
  prompt,
  requestOf,
  run,
  RUN_1,
  subagent,
  thought,
  threadOf,
  withRequests,
  WORKSPACE_ROOT,
} from '../testing/turns.ts';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { forgetLogStates } from './logState.ts';

type Props = Partial<ComponentProps<typeof ConversationTimeline>>;

const asked = prompt('ask', 'Run sh slow.sh, then node test.js.');
const why = (id = 'why', words = 'I will run the script first. Then the test.') =>
  thought(id, words, { at: 1 });
const OUTPUT = Array.from({ length: 60 }, (_, line) => `line ${line}`).join('\n');
const step = (id: string, title: string, status: 'running' | 'completed' = 'completed') =>
  command(id, `sh ${id}.sh`, { title, status, output: OUTPUT });
const slow = (status?: 'running' | 'completed') => step('slow', 'Run the slow script', status);
const test = (status?: 'running' | 'completed') => step('test', 'Run the test', status);
const list = () => step('list', 'List the files');
const read = () => step('read', 'Read the clock');

const live = (...items: OrchestrationV2TurnItem[]) =>
  threadOf([asked, ...items], [run(RUN_1, 'running')]);
const over = (...items: OrchestrationV2TurnItem[]) =>
  threadOf(
    [asked, ...items, answer('end', 'Done.', { at: 20 })],
    [run(RUN_1, 'completed', { to: 30 })],
  );

const draw = async (
  projection: OrchestrationV2ThreadProjection,
  { width, height = 800, ...props }: Props & { width?: number; height?: number } = {},
) => {
  const ui = (next: OrchestrationV2ThreadProjection, more: Props = {}) => (
    <div
      style={{
        width: width ?? '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <ConversationTimeline
        projection={next}
        status="live"
        workspaceRoot={WORKSPACE_ROOT}
        {...props}
        {...more}
      />
    </div>
  );
  const view = await render(ui(projection), { height });
  await frames();
  return {
    container: view.container,
    redraw: async (next: OrchestrationV2ThreadProjection, more: Props = {}) => {
      await view.rerender(ui(next, more));
      await frames();
    },
  };
};

const lines = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('.cui-log-line'),
];
/** The line that says `words`. */
function line(container: HTMLElement, words: string): HTMLElement {
  const found = lines(container).find((each) => each.textContent?.includes(words));
  if (found === undefined) throw new Error(`No line says ${words}: ${container.textContent}`);
  return found;
}
/** What every line says, from the top, as the page lays them out. */
const said = (container: HTMLElement) =>
  lines(container)
    .map((each) => ({
      top: each.getBoundingClientRect().top,
      words: each.querySelector('.cui-log-label')?.textContent ?? '',
    }))
    .sort((one, other) => one.top - other.top)
    .map(({ words }) => words);

const place = (element: Element) => {
  const { left, top } = element.getBoundingClientRect();
  return { left, top };
};
const words = (element: Element) => element.querySelector('.cui-log-words')?.textContent;

/** Presses a line, and answers what moved, changed or was made anew. */
const press = async (container: HTMLElement, label: string) => {
  const pressed = line(container, label);
  const before = { ...place(pressed), words: words(pressed) };
  pressed.focus({ preventScroll: true });
  await act(async () => pressed.click());
  await frames(8);
  return { pressed, before, after: { ...place(pressed), words: words(pressed) } };
};
/** Presses a line that must not move by a pixel, nor change its words. */
const pressInPlace = async (container: HTMLElement, label: string) => {
  const { pressed, before, after } = await press(container, label);
  expect(pressed.isConnected, label).toBe(true);
  expect(after, label).toEqual(before);
  expect(document.activeElement, label).toBe(pressed);
  return pressed;
};
const bodyOf = (pressed: Element) => pressed.parentElement?.querySelector('.cui-log-body');

describe('the owner’s turn', () => {
  it('opens the running step under itself, with the thought above it untouched', async () => {
    const { container } = await draw(live(why(), slow('running')));
    expect(said(container)).toEqual(['I will run the script first.', 'Run the slow script']);
    const thoughtBefore = place(line(container, 'I will run'));
    const pressed = await pressInPlace(container, 'Run the slow script');
    const body = bodyOf(pressed);
    expect(body?.textContent).toContain('sh slow.sh');
    expect(body?.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      pressed.getBoundingClientRect().bottom,
    );
    expect(said(container)).toEqual(['I will run the script first.', 'Run the slow script']);
    expect(place(line(container, 'I will run'))).toEqual(thoughtBefore);
    // And closes in place.
    await pressInPlace(container, 'Run the slow script');
    expect(bodyOf(pressed)).toBeNull();
  });

  it('opens the thought under itself, live as well', async () => {
    const { container } = await draw(live(why(), slow('running')));
    const pressed = await pressInPlace(container, 'I will run the script first.');
    expect(bodyOf(pressed)?.textContent).toContain('Then the test.');
    expect(line(container, 'Run the slow script').textContent).not.toContain('Then the test.');
  });

  it('has one left edge for every line, closed and open, live and over', async () => {
    const items = [list(), why(), read()];
    const { container, redraw } = await draw(live(...items, slow('running')));
    const edges = () =>
      new Set(
        lines(container).map((each) => each.querySelector('svg')?.getBoundingClientRect().left),
      );
    expect(edges().size).toBe(1);
    const [edge] = edges();
    await pressInPlace(container, 'Ran 2 commands');
    expect(lines(container)).toHaveLength(5);
    expect([...edges()]).toEqual([edge]);
    await redraw(live(...items, slow(), answer('said', 'Looking.', { streaming: true })));
    expect([...edges()]).toEqual([edge]);
  });
});

describe('the heading', () => {
  it('stays as it is pressed, and only the finished rows come under it', async () => {
    const { container } = await draw(live(list(), read(), slow('running'), test('running')));
    expect(said(container)).toEqual(['Ran 2 commands', 'Run the slow script', 'Run the test']);
    const running = line(container, 'Run the slow script');
    const body = await pressInPlace(container, 'Run the slow script').then(bodyOf);
    const heading = await pressInPlace(container, 'Ran 2 commands');
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(said(container)).toEqual([
      'Ran 2 commands',
      'List the files',
      'Read the clock',
      'Run the slow script',
      'Run the test',
    ]);
    // What was open is the very same elements.
    expect(line(container, 'Run the slow script')).toBe(running);
    expect(bodyOf(running)).toBe(body);
    await pressInPlace(container, 'Ran 2 commands');
    expect(said(container)).toEqual(['Ran 2 commands', 'Run the slow script', 'Run the test']);
    expect(line(container, 'Run the slow script')).toBe(running);
    expect(bodyOf(running)).toBe(body);
  });

  it('opens a group that is over, and each of its rows, in place', async () => {
    const { container } = await draw(
      live(list(), why(), read(), slow(), answer('said', 'Looking.', { streaming: true })),
      { height: 2000 },
    );
    expect(said(container)).toEqual(['Ran 3 commands']);
    await pressInPlace(container, 'Ran 3 commands');
    for (const label of ['List the files', 'I will run', 'Read the clock']) {
      const pressed = await pressInPlace(container, label);
      expect(bodyOf(pressed), label).not.toBeNull();
    }
    // Closing the heading leaves the rows that are open.
    await pressInPlace(container, 'Ran 3 commands');
    expect(said(container)).toEqual([
      'Ran 3 commands',
      'List the files',
      'I will run the script first.',
      'Read the clock',
    ]);
  });

  it('says how many failed, in the same words closed and open', async () => {
    const broke = command('broke', 'node test.js', {
      status: 'failed',
      exitCode: 1,
      title: 'Test',
    });
    const { container } = await draw(live(list(), broke, slow('running')));
    const heading = await pressInPlace(container, 'Ran 2 commands');
    expect(words(heading)).toContain('· 1 failed');
  });

  it('is what the keyboard goes to when the row it was on folds into it', async () => {
    const { container, redraw } = await draw(live(list(), read(), slow('running')));
    await pressInPlace(container, 'Run the slow script');
    await redraw(live(list(), read(), slow(), test('running')));
    expect(said(container)).toEqual(['Ran 3 commands', 'Run the slow script', 'Run the test']);
    await press(container, 'Run the slow script');
    expect(said(container)).toEqual(['Ran 3 commands', 'Run the test']);
    expect(document.activeElement).toBe(line(container, 'Ran 3 commands'));
  });
});

describe('a row the person opened', () => {
  it('keeps its place and its elements while its step ends, the next start, and it settles', async () => {
    const { container, redraw } = await draw(live(why(), slow('running')));
    const pressed = await pressInPlace(container, 'Run the slow script');
    const output = container.querySelector<HTMLElement>('.cui-log-output');
    if (output === null) throw new Error('It shows no output.');
    output.scrollTop = 120;
    await frames();
    const at = place(pressed);
    const same = (label: string) => {
      expect(place(pressed), label).toEqual(at);
      expect(pressed.isConnected, label).toBe(true);
      expect(document.activeElement, label).toBe(pressed);
      expect(container.querySelector('.cui-log-output'), label).toBe(output);
      expect(output.scrollTop, label).toBe(120);
    };
    await redraw(live(why(), slow()));
    same('its step ended');
    await redraw(live(why(), slow(), test('running')));
    same('the next started');
    await redraw(live(why(), slow(), test()));
    same('the next ended');
    await redraw(live(why(), slow(), test(), read(), why('then', 'Now the last one.')));
    same('a heading was needed');
    expect(said(container)).toEqual([
      'I will run the script first.',
      'Run the slow script',
      'Ran 2 commands',
      'Now the last one.',
      'Thinking',
    ]);
    await redraw(live(why(), slow(), test(), read(), answer('said', 'So', { streaming: true })));
    same('the group settled');
    await redraw(over(why(), slow(), test(), read()));
    same('the turn ended');
    expect(container.querySelector('.cui-log-turn-button')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    // Closed, it folds into the heading, which takes its place.
    await press(container, 'Run the slow script');
    expect(said(container)).toEqual(['Ran 3 commands']);
    expect(document.activeElement).toBe(line(container, 'Ran 3 commands'));
  });

  it('hands the keyboard to the heading, and not to a row above it, as it folds', async () => {
    const { container, redraw } = await draw(live(slow('running')), { height: 2000 });
    await pressInPlace(container, 'Run the slow script');
    const steps = [slow(), list(), read(), test('running')];
    await redraw(live(...steps));
    await pressInPlace(container, 'Run the test');
    await redraw(live(slow(), list(), read(), test(), step('last', 'The last', 'running')));
    expect(said(container)).toEqual([
      'Run the slow script',
      'Ran 3 commands',
      'Run the test',
      'The last',
    ]);
    await press(container, 'Run the test');
    expect(document.activeElement).toBe(line(container, 'Ran 3 commands'));
  });

  it('keeps its place while steps beside it end', async () => {
    const items = (first: 'running' | 'completed', last: 'running' | 'completed' = 'running') => [
      why(),
      step('a', 'Step A', first),
      step('b', 'Step B', 'running'),
      step('c', 'Step C', last),
    ];
    const { container, redraw } = await draw(live(...items('running')));
    const pressed = await pressInPlace(container, 'Step B');
    const at = place(pressed);
    await redraw(live(...items('completed')));
    expect(place(pressed)).toEqual(at);
    await redraw(live(...items('completed', 'completed')));
    expect(place(pressed)).toEqual(at);
  });

  it('does not move as it closes while its step still runs', async () => {
    const { container, redraw } = await draw(
      live(step('a', 'Step A', 'running'), step('b', 'Step B', 'running')),
    );
    await pressInPlace(container, 'Step B');
    await redraw(live(step('a', 'Step A'), step('b', 'Step B', 'running')));
    await pressInPlace(container, 'Step B');
  });
});

describe('a step that waits', () => {
  it('opens in place, over its card', async () => {
    const projection = withRequests(
      live(
        list(),
        read(),
        command('may', 'rm -r build', {
          title: 'Remove the build',
          status: 'running',
          native: 't',
        }),
        approval('may-i', 'waiting', { native: 't' }),
      ),
      requestOf('may-i'),
    );
    const { container } = await draw(projection);
    const pressed = await pressInPlace(container, 'Remove the build');
    expect(bodyOf(pressed)?.textContent).toContain('Waiting for your approval');
    const card = container.querySelector('[data-item-kind="approval_request"]');
    expect(card?.getBoundingClientRect().top).toBeGreaterThan(
      bodyOf(pressed)?.getBoundingClientRect().bottom ?? Infinity,
    );
  });
});

describe('several that run', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => step(`n${index}`, `Step ${index}`, 'running'));

  it('each have a row, which opens in place', async () => {
    const { container } = await draw(live(...many(3)));
    expect(said(container)).toEqual(['Step 0', 'Step 1', 'Step 2']);
    await pressInPlace(container, 'Step 1');
    expect(said(container)).toEqual(['Step 0', 'Step 1', 'Step 2']);
  });

  it('past four are the latest four, and a line that opens in place to the others', async () => {
    const { container } = await draw(live(list(), read(), ...many(6)));
    const closed = ['Ran 2 commands', '+2 more running', 'Step 2', 'Step 3', 'Step 4', 'Step 5'];
    expect(said(container)).toEqual(closed);
    const more = await pressInPlace(container, '+2 more running');
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(said(container)).toEqual([
      ...closed.slice(0, 2),
      'Step 0',
      'Step 1',
      ...closed.slice(2),
    ]);
    await pressInPlace(container, '+2 more running');
    expect(said(container)).toEqual(closed);
  });

  it('are subagents too', async () => {
    const agents = [
      subagent('one', 'Find timers', { status: 'running', progress: 'Read 12 files' }),
      subagent('two', 'Find sleeps'),
      subagent('three', 'Find waits'),
    ];
    const { container } = await draw(live(...agents));
    expect(said(container).slice(0, 2)).toEqual(['2 subagents', 'Find timers']);
    const pressed = await pressInPlace(container, 'Find timers');
    expect(bodyOf(pressed)?.textContent).toContain('Its task');
    await pressInPlace(container, '2 subagents');
    expect(said(container).slice(0, 4)).toEqual([
      '2 subagents',
      'Find timers',
      'Find sleeps',
      'Find waits',
    ]);
  });
});

describe('the box of an open heading', () => {
  const steps = (count: number) =>
    Array.from({ length: count }, (_, index) => step(`n${index}`, `Step ${index}`));
  const boxOf = (container: HTMLElement) => {
    const box = container.querySelector<HTMLElement>('ul.cui-log-steps');
    if (box === null) throw new Error('It has no box.');
    return box;
  };
  const scroll = async (box: HTMLElement, top: number) => {
    await act(async () => {
      box.scrollTop = top;
      box.dispatchEvent(new Event('scroll'));
    });
    await frames(4);
  };
  const fromEnd = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight;

  // Fifteen are all drawn; sixty draw the ones near what the box shows.
  for (const count of [15, 60]) {
    describe(`over ${count} steps`, () => {
      it('scrolls, fades where it cuts, and keeps what runs in sight below it', async () => {
        const { container, redraw } = await draw(live(...steps(count), slow('running')), {
          height: 1000,
        });
        const running = line(container, 'Run the slow script');
        await pressInPlace(container, `Ran ${count} commands`);
        const box = boxOf(container);
        expect(box.clientHeight).toBe(288);
        expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
        // It opens at its end while the agent is there.
        expect(fromEnd(box)).toBeLessThanOrEqual(1);
        expect(box.hasAttribute('data-cut-above')).toBe(true);
        expect(box.hasAttribute('data-cut-below')).toBe(false);
        expect(getComputedStyle(box).maskImage).toContain('linear-gradient');
        expect(box.contains(running)).toBe(false);
        expect(running.getBoundingClientRect().top).toBeGreaterThanOrEqual(
          box.getBoundingClientRect().bottom,
        );
        // At its end, it follows what joins it, and the line of what runs stands still.
        const at = place(running).top;
        await redraw(live(...steps(count), slow(), test('running')));
        expect(fromEnd(box)).toBeLessThanOrEqual(1);
        expect(box.textContent).toContain('Run the slow script');
        expect(place(line(container, 'Run the test')).top).toBe(at);
        // Scrolled up, it stays.
        await scroll(box, 40);
        await redraw(live(...steps(count), slow(), test(), step('last', 'The last', 'running')));
        expect(box.scrollTop).toBe(40);
        expect(box.hasAttribute('data-cut-below')).toBe(true);
      });

      it('keeps a row opened in it as it was, closed, as a step joins and as it settles', async () => {
        const { container, redraw } = await draw(live(...steps(count), slow('running')), {
          height: 1400,
        });
        await pressInPlace(container, `Ran ${count} commands`);
        await scroll(boxOf(container), 30);
        const pressed = await pressInPlace(container, 'Step 4');
        const output = container.querySelector<HTMLElement>('.cui-log-output');
        if (output === null) throw new Error('It shows no output.');
        output.scrollTop = 120;
        await frames();
        const same = (label: string) => {
          expect(line(container, 'Step 4'), label).toBe(pressed);
          expect(container.querySelector('.cui-log-output'), label).toBe(output);
          expect(output.scrollTop, label).toBe(120);
          expect(document.activeElement, label).toBe(pressed);
        };
        // Its height is added to the box's.
        expect(boxOf(container).clientHeight).toBeGreaterThan(288 + 250);
        await redraw(live(...steps(count), slow(), test('running')));
        same('a step joined');
        await act(async () => line(container, `Ran ${count + 1} commands`).click());
        await frames(8);
        same('the heading closed');
        expect(said(container)).toEqual([`Ran ${count + 1} commands`, 'Step 4', 'Run the test']);
        expect(getComputedStyle(boxOf(container)).maskImage).toBe('none');
        expect(boxOf(container).scrollHeight).toBe(boxOf(container).clientHeight);
        await redraw(live(...steps(count), slow(), test()));
        same('another joined');
        await redraw(
          live(...steps(count), slow(), test(), answer('said', 'So', { streaming: true })),
        );
        same('the group settled');
        await act(async () => line(container, `Ran ${count + 2} commands`).click());
        await frames(8);
        same('the heading opened');
        expect(boxOf(container).scrollHeight).toBeGreaterThan(boxOf(container).clientHeight);
      });

      it('moves no line as a row of it opens and closes, wherever it is scrolled', async () => {
        const { container } = await draw(live(...steps(count), slow('running')), { height: 1400 });
        await pressInPlace(container, `Ran ${count} commands`);
        const last = `Step ${count - 2}`;
        for (const [top, label] of [
          [0, 'Step 2'],
          [50, 'Step 5'],
          [100_000, last],
        ] as const) {
          await scroll(boxOf(container), top);
          await pressInPlace(container, label);
          await pressInPlace(container, label);
        }
      });
    });
  }

  it('does not scroll over a group that is only just too tall, and has none to scroll under it', async () => {
    for (const [count, scrolls] of [
      [11, false],
      [13, false],
      [14, true],
    ] as const) {
      const { container } = await draw(live(...steps(count), slow('running')), {
        height: 1000,
        'aria-label': `${count}`,
      });
      await pressInPlace(container, `Ran ${count} commands`);
      const box = boxOf(container);
      expect(box.scrollHeight > box.clientHeight, `${count}`).toBe(scrolls);
      expect(box.hasAttribute('data-cut-above'), `${count}`).toBe(scrolls);
      forgetLogStates();
      container.remove();
    }
  });

  it('has the same left edge as every other line', async () => {
    const { container } = await draw(live(...steps(15), slow('running')));
    await pressInPlace(container, 'Ran 15 commands');
    const edges = new Set(
      lines(container).map((each) => each.querySelector('svg')?.getBoundingClientRect().left),
    );
    expect(edges.size).toBe(1);
  });
});

describe('the line of what runs', () => {
  it('stands still from the second step on, and the thinking line stands in its place', async () => {
    const { container, redraw } = await draw(live(slow('running')));
    const last = () => lines(container).at(-1)?.getBoundingClientRect().top;
    await redraw(live(slow(), test('running')));
    const at = last();
    const turn = [
      [slow(), test()],
      [slow(), test(), step('c', 'Step C', 'running')],
      [slow(), test(), step('c', 'Step C')],
      [slow(), test(), step('c', 'Step C'), step('d', 'Step D', 'running')],
    ];
    for (const items of turn) {
      await redraw(live(...items));
      expect(last()).toBe(at);
    }
    expect(said(container)).toEqual(['Ran 3 commands', 'Step D']);
  });
});

describe('a screen reader and the keyboard', () => {
  it('hear each row by its name, how many there are, and go in the order they stand', async () => {
    const { container } = await draw(live(list(), read(), slow('running'), test('running')));
    const rows = () =>
      page
        .getByRole('listitem')
        .elements()
        .filter((row) => row.closest('[aria-label="Steps"]'));
    expect(rows()).toHaveLength(2);
    await pressInPlace(container, 'Ran 2 commands');
    expect(rows()).toHaveLength(4);
    expect(page.getByRole('button', { name: 'Running: Run the test' }).query()).not.toBeNull();
    line(container, 'Ran 2 commands').focus();
    const order: Array<string | undefined> = [];
    for (let index = 0; index < 5; index += 1) {
      order.push(document.activeElement?.querySelector('.cui-log-label')?.textContent ?? undefined);
      await userEvent.keyboard('{Tab}');
    }
    expect(order).toEqual(said(container));
  });
});

describe('a screen reader in a long group', () => {
  it('hears one list, with the place of each row in it', async () => {
    const steps = Array.from({ length: 60 }, (_, index) => step(`n${index}`, `Step ${index}`));
    const { container } = await draw(live(...steps, slow('running'), test('running')));
    await pressInPlace(container, 'Ran 60 commands');
    const placeOf = (label: string) => {
      const row = line(container, label).closest('li');
      return [row?.getAttribute('aria-posinset'), row?.getAttribute('aria-setsize')];
    };
    expect(placeOf('Step 59')).toEqual(['60', '62']);
    expect(placeOf('Run the slow script')).toEqual(['61', '62']);
    expect(placeOf('Run the test')).toEqual(['62', '62']);
  });
});

describe('in a narrow pane', () => {
  it('opens in place too', async () => {
    const { container } = await draw(live(list(), why(), read(), slow('running')), { width: 360 });
    await pressInPlace(container, 'Run the slow script');
    await pressInPlace(container, 'I will run');
    await pressInPlace(container, 'Ran 2 commands');
    const timeline = container.querySelector<HTMLElement>('.cui-timeline');
    expect(timeline?.scrollWidth).toBe(timeline?.clientWidth);
  });
});

describe('where the person scrolled up', () => {
  it('moves no line at a press, nor as the turn goes on below', async () => {
    const before = Array.from({ length: 10 }, (_, index) =>
      answer(`w${index}`, 'Words of the turn. '.repeat(40), { at: 1 }),
    );
    const running = Array.from({ length: 4 }, (_, index) =>
      step(`n${index}`, `Step ${index}`, 'running'),
    );
    const items = [...before, list(), read(), why(), ...running];
    const { container, redraw } = await draw(live(...items), { height: 500 });
    await frames(10);
    const scroller = container.querySelector<HTMLElement>('.cui-timeline');
    if (scroller === null) throw new Error('No timeline');
    // What it shows is out of sight below them, and the end of the turn with it.
    await press(container, 'Step 3');
    await frames(8);
    await act(async () => {
      scroller.scrollTop -= 200;
      scroller.dispatchEvent(new Event('scroll'));
    });
    await frames(8);
    const heading = await pressInPlace(container, 'Ran 2 commands');
    const [top, scrolled] = [place(heading).top, scroller.scrollTop];
    await redraw(live(...before, list(), read(), why(), ...running, test('running')));
    await redraw(live(...before, list(), read(), why(), ...running, test(), why('two', 'So.')));
    expect(place(heading).top).toBe(top);
    expect(scroller.scrollTop).toBe(scrolled);
  });
});
