/**
 * What an agent is doing now, in a real page: a step that runs, one that waits for the person, one
 * they declined, and the line of a group the agent is in, closed and opened.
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
import { cdp, page, userEvent } from 'vite-plus/test/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import type { CommandOutputUpdate, ConversationItemSource } from '../items/itemSource.ts';
import { contrastOf } from '../testing/contrast.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import {
  approval,
  at,
  command,
  edit,
  prompt,
  question,
  requestOf,
  run,
  RUN_1,
  subagent,
  thought,
  threadOf,
  tool,
  withRequests,
  WORKSPACE_ROOT,
} from '../testing/turns.ts';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { NOT_KEPT_WORDS } from './CommandOutput.tsx';

type Props = Partial<ComponentProps<typeof ConversationTimeline>>;

const RUNNING = [run(RUN_1, 'running')];
const asked = prompt('ask', 'Fix src/clock.js.');
const FIND = 'Search more widely for src/clock.js';
const why = thought('why', 'I can’t find the files. I will look wider.', { at: 1, until: 2 });
const find = (status: 'running' | 'completed' | 'failed' = 'running') =>
  command('find', 'find /Users/ada -name clock.js | head -20', {
    at: 2,
    title: FIND,
    status,
    native: 'toolu_find',
  });
const mayFind = (status: 'waiting' | 'completed') =>
  approval('may-find', status, { at: 2, native: 'toolu_find' });
const doing = (id: string, title: string, more: { at?: number; until?: number } = {}) =>
  command(id, 'ls', { title, status: 'running', ...more });

const turn = (
  items: readonly OrchestrationV2TurnItem[],
  ...requests: Array<ReturnType<typeof requestOf>>
) => withRequests(threadOf([asked, ...items], RUNNING), ...requests);
const waitingTurn = turn([why, find(), mayFind('waiting')], requestOf('may-find'));
const approvedTurn = turn([why, find(), mayFind('completed')], requestOf('may-find', 'accept', 60));
const declinedTurn = turn(
  [why, find('failed'), mayFind('completed')],
  requestOf('may-find', 'decline', 60),
);

/** Asks the page for reduced motion, or no longer. */
const reducedMotion = async (reduced: boolean) => {
  const session = cdp() as unknown as {
    readonly send: (method: string, params: object) => Promise<unknown>;
  };
  await session.send('Emulation.setEmulatedMedia', {
    features: reduced ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [],
  });
};

/** The page's clock, so many seconds after the fixtures' time. */
const clock = (seconds: number) => vi.setSystemTime(new Date(at(seconds).epochMilliseconds));
const tick = async (seconds: number) => {
  await act(async () => {
    vi.advanceTimersByTime(seconds * 1000);
  });
  await frames();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
});
afterEach(async () => {
  vi.useRealTimers();
  await reducedMotion(false);
});

const draw = async (
  projection: OrchestrationV2ThreadProjection,
  props: Props = {},
  options: { appearance?: Appearance; height?: number } = {},
) => {
  const ui = (next: OrchestrationV2ThreadProjection, more: Props = {}) => (
    <ConversationTimeline
      projection={next}
      status="live"
      workspaceRoot={WORKSPACE_ROOT}
      {...props}
      {...more}
    />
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

const lines = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('.cui-log-line'),
];
function line(container: HTMLElement, words: string): HTMLElement {
  const found = lines(container).find((each) => each.textContent?.includes(words));
  if (found === undefined) throw new Error(`No line says ${words}: ${container.textContent}`);
  return found;
}
const press = async (container: HTMLElement, words: string) => {
  await act(async () => line(container, words).click());
  await frames();
};
/** Opens a group whose one step its line names, then that step's own row. */
const openStep = async (container: HTMLElement, heading: string, step: string) => {
  await press(container, heading);
  await press(container, step);
};

/** A line whose name, to a screen reader, holds `name`. */
const named = (name: string) =>
  page.getByRole('button', { name: new RegExp(name.replaceAll(/[.·]/gu, '.'), 'u') }).query();
/** What moves in an element, but for what turns an arrow as it opens. */
const motion = (element: Element) =>
  element
    .getAnimations({ subtree: true })
    .filter((animation) => animation instanceof CSSAnimation)
    .map((animation) => animation.animationName);

/** What a line's marks say, as the page draws them. */
const marks = (element: HTMLElement) => ({
  spins: element.querySelector('.cui-log-ring') !== null,
  waits: element.querySelector('.cui-log-content[data-mark="waiting"]') !== null,
  shimmers: element.querySelector('.cui-log-shimmer') !== null,
  time: element.querySelector('.cui-log-ran')?.textContent || null,
});
const PLAIN = { spins: false, waits: false, shimmers: false, time: null };

/** An output the test prints by hand. */
function outputs() {
  const senders = new Map<string, (update: CommandOutputUpdate) => void>();
  const source: ConversationItemSource = {
    item: async () => null,
    commandOutput: ({ itemId }, onChange) => {
      senders.set(itemId, onChange);
      return () => senders.delete(itemId);
    },
  };
  let view = EMPTY_COMMAND_OUTPUT;
  const print = async (itemId: string, text: string, running = true) => {
    view = applyCommandOutputFrame(view, { kind: 'append', text, truncated: false, running });
    await act(async () => senders.get(itemId)?.({ view }));
    await frames();
  };
  return { source, print };
}

describe('a step that runs', () => {
  it('has a ring, a label that shimmers at full strength and its time, always in sight', async () => {
    clock(105);
    const { container } = await draw(approvedTurn);
    const live = line(container, FIND);
    // Counted from the answer, a minute after it was asked.
    expect(marks(live)).toEqual({ spins: true, waits: false, shimmers: true, time: '45s' });
    const time = live.querySelector<HTMLElement>('.cui-log-ran');
    expect(time?.getBoundingClientRect().width).toBeGreaterThan(10);
    const label = live.querySelector<HTMLElement>('.cui-log-shimmer');
    const strong = document.createElement('span');
    strong.style.color = 'var(--gray-12)';
    container.querySelector('.consola-conversation')?.append(strong);
    const images = label === null ? '' : getComputedStyle(label).backgroundImage;
    expect(images.startsWith(`linear-gradient(100deg, ${getComputedStyle(strong).color} 0%`)).toBe(
      true,
    );
    strong.remove();

    // Opened, its own row has the marks, and the rows beside it have none.
    await press(container, FIND);
    expect(marks(line(container, FIND))).toEqual({
      spins: true,
      waits: false,
      shimmers: true,
      time: '45s',
    });
    expect(marks(line(container, 'I can’t find the files.'))).toEqual(PLAIN);
  });

  it('says nothing of its time before two seconds, then counts, and draws nothing else', async () => {
    clock(2);
    const { container } = await draw(turn([why, doing('run', 'Run the suite', { at: 2 })]));
    const ran = () => marks(line(container, 'Run the suite')).time;
    expect(ran()).toBeNull();
    await tick(1);
    expect(ran()).toBeNull();
    await tick(1);
    expect(ran()).toBe('2s');
    await press(container, 'Run the suite');
    await tick(10);
    const changed: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { target } of records) {
        const around = target instanceof Element ? target : target.parentElement;
        const where = around?.closest('.cui-log-ran, .cui-log-elapsed');
        changed.push(where?.className ?? `elsewhere: ${around?.outerHTML}`);
      }
    });
    observer.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    await tick(91);
    observer.disconnect();
    expect(ran()).toBe('1m 43s');
    expect(new Set(changed)).toEqual(new Set(['cui-log-ran', 'cui-log-elapsed']));
  });

  it('is said to a screen reader in its row’s name, without the ticking', async () => {
    clock(105);
    const { container } = await draw(approvedTurn);
    expect(named(`Running: ${FIND}`)).not.toBeNull();
    await press(container, FIND);
    expect(named(`Running: ${FIND}`)).not.toBeNull();
    expect(named('1 step · running')).not.toBeNull();
    for (const time of container.querySelectorAll('.cui-log-ran')) {
      expect(time.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(time.closest('[aria-live]')).toBeNull();
    }
  });

  it('is told apart with no motion: a still ring with a dot', async () => {
    clock(105);
    await reducedMotion(true);
    const { container } = await draw(approvedTurn);
    await press(container, FIND);
    const own = line(container, FIND);
    expect(marks(own)).toMatchObject({ spins: true, time: '45s' });
    const drawn = (selector: string) => {
      const part = own.querySelector(selector);
      return part !== null && getComputedStyle(part).display !== 'none';
    };
    expect(drawn('.cui-log-ring-dot')).toBe(true);
    expect(drawn('.cui-log-ring-arc')).toBe(false);
    expect(motion(own)).toEqual([]);
    // Its words are stronger than a finished row's.
    const color = (element: Element | null) => element && getComputedStyle(element).color;
    expect(color(own.querySelector('.cui-log-label'))).not.toBe(
      color(line(container, 'I can’t find').querySelector('.cui-log-label')),
    );
  });

  it('spins where motion is welcome', async () => {
    const { container } = await draw(approvedTurn);
    const ring = line(container, FIND).querySelector('.cui-log-ring');
    expect(ring && motion(ring)).toEqual(['cui-log-ring']);
    expect(ring?.querySelector('.cui-log-ring-dot')).not.toBeNull();
  });

  it('is named with how many more run beside it', async () => {
    clock(30);
    const { container } = await draw(
      turn([
        doing('a', 'Run the first suite', { at: 2 }),
        doing('b', 'Run the second suite', { at: 5 }),
        doing('c', 'Run the third suite', { at: 10 }),
      ]),
    );
    const live = line(container, 'Run the third suite');
    expect(live.textContent).toContain('+2 more running');
    expect(marks(live)).toMatchObject({ spins: true, time: '20s' });
    await press(container, 'Run the third suite');
    expect(line(container, '3 steps').textContent).toBe('3 steps · 3 running');
    expect(marks(line(container, 'Run the first suite')).time).toBe('28s');
    expect(marks(line(container, 'Run the second suite')).time).toBe('25s');
    expect(marks(line(container, 'Run the third suite')).time).toBe('20s');
  });

  it('has a heading that is still, and says no step’s name, while its group is open', async () => {
    const { container } = await draw(
      turn([why, command('a', 'ls', { title: 'List the files' }), doing('b', 'Run the suite')]),
    );
    await press(container, 'Run the suite');
    const heading = line(container, '2 steps');
    expect(heading.textContent).toBe('2 steps · 1 running');
    expect(marks(heading)).toEqual(PLAIN);
    expect(motion(heading)).toEqual([]);
    expect(
      lines(container).filter((each) => each.textContent?.includes('Run the suite')),
    ).toHaveLength(1);
  });

  it('marks every kind the same way: an edit, a tool, a subagent', async () => {
    clock(30);
    const each: ReadonlyArray<[OrchestrationV2TurnItem, string]> = [
      [
        edit('e', `${WORKSPACE_ROOT}/src/clock.js`, { status: 'running', at: 10 }),
        'Edit src/clock.js',
      ],
      [tool('t', 'sprocket.lookup_ticket', {}, { status: 'running', at: 10 }), 'lookup_ticket'],
      [subagent('s', 'Find timers', { status: 'running', at: 10 }), 'Find timers'],
    ];
    const { container, redraw } = await draw(turn([]));
    for (const [item, words] of each) {
      await redraw(turn([item]));
      expect(marks(line(container, words)), words).toMatchObject({ spins: true, time: '20s' });
    }
    // Several subagents: their line, then each one's own.
    await redraw(
      turn([
        subagent('one', 'Find timers', { status: 'running', at: 10 }),
        subagent('two', 'Find sleeps', { status: 'running', at: 20 }),
        subagent('three', 'Find waits', { at: 10, until: 15 }),
      ]),
    );
    expect(marks(line(container, '3 subagents'))).toMatchObject({ spins: true, time: '20s' });
    await press(container, '3 subagents');
    expect(marks(line(container, '3 subagents'))).toEqual(PLAIN);
    expect(marks(line(container, 'Find timers')).time).toBe('20s');
    expect(marks(line(container, 'Find sleeps')).time).toBe('10s');
    expect(marks(line(container, 'Find waits'))).toEqual(PLAIN);
  });
});

describe('what an opened step that runs says', () => {
  it('is for how long, and that nothing was printed yet', async () => {
    clock(163);
    const { source, print } = outputs();
    const { container } = await draw(approvedTurn, { itemSource: source });
    await openStep(container, FIND, FIND);
    await print('find', '');
    const body = () => container.querySelector('.cui-log-body')?.textContent ?? '';
    expect(body()).toContain('Running for 1m 43s. No output yet.');
    expect(container.textContent).not.toContain('Still running');
    expect(body()).toContain('You approved this');
    await tick(1);
    expect(body()).toContain('Running for 1m 44s. No output yet.');
    // Opened in the middle of a second, it and its row still say the same time.
    await press(container, FIND);
    clock(164.6);
    vi.advanceTimersByTime(500);
    await press(container, FIND);
    expect(marks(line(container, FIND)).time).toBe('1m 45s');
    expect(body()).toContain('Running for 1m 45s.');
    // With output, it goes on at its end, until the command ends.
    await print('find', './src/clock.js\n');
    const output = container.querySelector('.cui-log-output');
    expect(output?.textContent).toBe('./src/clock.js\nRunning…');
    expect(body()).not.toContain('No output yet');
    await print('find', './test.js\n', false);
    expect(output?.textContent).toBe('./src/clock.js\n./test.js\n');
  });

  it('goes on no longer once its step ended, though more may come', async () => {
    const { source, print } = outputs();
    const ran = command('find', 'find .', { title: FIND, until: 9 });
    const { container } = await draw(turn([ran, doing('b', 'Run the suite')]), {
      itemSource: source,
    });
    await openStep(container, 'Run the suite', FIND);
    await print('find', './src/clock.js\n');
    expect(container.querySelector('.cui-log-output')?.textContent).toBe('./src/clock.js\n');
  });

  it('is said of a tool too, and of a search that has found nothing yet', async () => {
    clock(30);
    const { container, redraw } = await draw(
      turn([tool('t', 'sprocket.lookup_ticket', { id: 'CAT-42' }, { status: 'running', at: 10 })]),
    );
    await press(container, 'lookup_ticket');
    expect(container.querySelector('.cui-log-body')?.textContent).toContain('Running for 20s.');
    const search = {
      ...tool('s', 'x', {}, { status: 'running', at: 10 }),
      type: 'file_search',
      pattern: 'sleep(',
    } as unknown as OrchestrationV2TurnItem;
    await redraw(turn([search]));
    await press(container, 'sleep(');
    const body = container.querySelector('.cui-log-body')?.textContent;
    expect(body).toContain('Running for 20s.');
    expect(body).not.toContain('Nothing found');
  });

  it('is nothing of the kind in a stored record', async () => {
    const { container } = await draw(approvedTurn, { status: undefined });
    for (const each of lines(container)) expect(marks(each)).toEqual(PLAIN);
    const group = lines(container).find((each) => each.matches('button'));
    await act(async () => group?.click());
    await frames();
    await press(container, FIND);
    const body = container.querySelector('.cui-log-body')?.textContent;
    expect(body).toContain(NOT_KEPT_WORDS);
    expect(body).not.toContain('Running');
    expect(body).not.toContain('Still running');
  });
});

describe('a step that waits for the person', () => {
  it('says so, in amber, with no motion and no time, closed and opened', async () => {
    clock(200);
    const { source, print } = outputs();
    const { container } = await draw(waitingTurn, { itemSource: source });
    const WAITS = { spins: false, waits: true, shimmers: false, time: null };
    const closed = line(container, FIND);
    expect(marks(closed)).toEqual(WAITS);
    expect(closed.textContent).toContain('Waiting for your approval');
    expect(motion(closed)).toEqual([]);
    const words = closed.querySelector('.cui-log-waiting');
    const amber = document.createElement('span');
    amber.style.color = 'var(--cui-log-amber)';
    closed.append(amber);
    expect(words && getComputedStyle(words).color).toBe(getComputedStyle(amber).color);
    amber.remove();
    // The turn still works, and the card is there to answer.
    expect(container.textContent).toContain('Working for');
    expect(container.querySelector('[data-item-kind="approval_request"] .cui-card')).not.toBeNull();

    await press(container, FIND);
    expect(line(container, '1 step').textContent).toBe('1 step · waiting for you');
    expect(marks(line(container, '1 step'))).toEqual(PLAIN);
    expect(marks(line(container, FIND))).toEqual(WAITS);
    await press(container, FIND);
    const body = () => container.querySelector('.cui-log-body')?.textContent ?? '';
    expect(body()).toContain('Waiting for your approval');
    expect(body()).not.toContain('Running');
    // Nor where it printed something before it asked.
    await print('find', './src/clock.js\n');
    expect(body()).toContain('./src/clock.js');
    expect(body()).not.toContain('Running');
    expect(named(`${FIND} Waiting for your approval`)).not.toBeNull();
  });

  it('waits for an answer, where the agent asked a question', async () => {
    const { container } = await draw(
      turn(
        [
          tool('ask-tool', 'AskUserQuestion', {}, { status: 'running', native: 'toolu_q' }),
          {
            ...question('asks', null),
            nativeItemRef: find().nativeItemRef && { ...find().nativeItemRef, nativeId: 'toolu_q' },
          } as never,
        ],
        requestOf('asks'),
      ),
    );
    expect(line(container, 'AskUserQuestion').textContent).toContain('Waiting for your answer');
  });

  it('runs once it was allowed, and its row is the same element', async () => {
    clock(62);
    const { container, redraw } = await draw(waitingTurn);
    await openStep(container, FIND, FIND);
    const own = line(container, FIND);
    const code = container.querySelector('.cui-log-code');
    await redraw(approvedTurn);
    expect(line(container, FIND)).toBe(own);
    expect(container.querySelector('.cui-log-code')).toBe(code);
    expect(marks(own)).toMatchObject({ spins: true, waits: false, time: '2s' });
    expect(container.textContent).not.toContain('Approved:');
    expect(container.querySelector('.cui-log-body')?.textContent).toContain('You approved this');
  });

  it('is said on the line beside what runs', async () => {
    const { container } = await draw(
      turn(
        [doing('a', 'Run the suite', { at: 1 }), find(), mayFind('waiting')],
        requestOf('may-find'),
      ),
    );
    const live = line(container, 'Run the suite');
    expect(live.textContent).toContain('1 waiting for you');
    expect(marks(live)).toMatchObject({ spins: true });
  });
});

describe('a step the person declined', () => {
  it('is declined, and not one that failed, ran or was stopped', async () => {
    const { source, print } = outputs();
    const { container } = await draw(declinedTurn, { itemSource: source });
    const group = line(container, '1 declined');
    expect(group.textContent).toContain('1 step');
    expect(group.textContent).not.toContain('failed');
    expect(group.textContent).not.toContain('Ran');
    await openStep(container, '1 declined', FIND);
    const own = line(container, FIND);
    expect(own.textContent).toContain('· declined');
    expect(own.querySelector('[data-failed]')).toBeNull();
    await print('find', 'The user does not want to proceed with this tool use.', false);
    const body = container.querySelector('.cui-log-body')?.textContent ?? '';
    expect(body).toContain('You declined this');
    expect(body).not.toContain('does not want to proceed');
    expect(body).not.toContain('exit');
    // The agent goes on.
    expect(marks(line(container, 'Thinking'))).toMatchObject({ spins: true });
  });
});

describe('between two steps', () => {
  it('thinks on, with the ring, under the thought it had', async () => {
    clock(20);
    const { container, redraw } = await draw(turn([why]));
    const thinking = line(container, 'Thinking');
    expect(marks(thinking)).toEqual({ spins: true, waits: false, shimmers: true, time: '18s' });
    expect(thinking.querySelector('.cui-log-thought')?.textContent).toBe('I can’t find the files.');
    // A thought that still comes is the same.
    await redraw(
      turn([thought('why', 'I can’t find the files. I', { at: 10, status: 'running' })]),
    );
    expect(marks(line(container, 'Thinking'))).toMatchObject({ spins: true, time: '10s' });
    await press(container, 'Thinking');
    expect(marks(line(container, 'Thinking'))).toMatchObject({ spins: true, time: '10s' });
    expect(container.querySelector('.cui-log-body')?.textContent).toContain('I can’t find');
  });

  it('never looks finished: it thinks, after the step it names', async () => {
    clock(20);
    const ran = command('a', 'ls', { title: 'List the files', at: 2, until: 8 });
    const { container, redraw } = await draw(turn([ran]));
    const alone = line(container, 'Thinking');
    expect(alone.textContent).toContain('after List the files');
    expect(marks(alone)).toEqual({ spins: true, waits: false, shimmers: true, time: '12s' });
    // Opened, it is the step's own line again, which says that the agent thinks on.
    await press(container, 'Thinking');
    expect(line(container, 'List the files').textContent).toContain('· thinking');
    expect(marks(line(container, 'List the files'))).toMatchObject({ spins: false });

    const broke = command('b', 'pnpm test', { title: 'Run it', status: 'failed', exitCode: 1 });
    await redraw(turn([why, ran, broke]));
    expect(line(container, 'Thinking').textContent).toContain('after Run it');
    await press(container, 'Thinking');
    const heading = line(container, '2 steps');
    expect(heading.textContent).toContain('2 steps · thinking');
    expect(marks(heading)).toMatchObject({ spins: true, shimmers: false });
  });

  it('thinks alone with the ring too', async () => {
    const { container } = await draw(turn([]));
    expect(marks(line(container, 'Thinking'))).toMatchObject({ spins: true, shimmers: true });
  });
});

describe('every mark', () => {
  it.each(['light', 'dark'] as const)('stands out, in the %s', async (appearance) => {
    clock(120);
    const { source, print } = outputs();
    const projection = turn(
      [
        why,
        command('ok', 'ls', { title: 'List the files' }),
        find(),
        mayFind('completed'),
        command('no', 'rm -r build', { title: 'Remove it', status: 'failed', native: 'toolu_no' }),
        approval('may-no', 'completed', { native: 'toolu_no' }),
        command('late', 'rm x', { title: 'Remove x', status: 'running', native: 'toolu_late' }),
        approval('may-late', 'waiting', { native: 'toolu_late' }),
        doing('more', 'Run the suite', { at: 30 }),
      ],
      requestOf('may-find', 'accept', 60),
      requestOf('may-no', 'decline', 70),
      requestOf('may-late'),
    );
    const { container } = await draw(
      projection,
      { itemSource: source },
      { appearance, height: 2400 },
    );
    // The card that waits is drawn as it was: its badge is Radix's.
    const poor = () =>
      [
        ...container.querySelectorAll(
          '[data-item-kind="work"], [data-item-kind="command_execution"]',
        ),
      ]
        .flatMap((row) => contrastOf(row))
        .filter(({ ratio }) => ratio < 4.5);
    /** With the pointer on it too, which lays a shade behind it. */
    const poorUnder = async (words: string) => {
      await userEvent.hover(line(container, words));
      await frames();
      return poor();
    };
    expect(poor()).toEqual([]);
    expect(await poorUnder('Run the suite')).toEqual([]);
    await press(container, 'Run the suite');
    expect(await poorUnder('Remove x')).toEqual([]);
    for (const words of [FIND, 'Remove it', 'Remove x', 'Run the suite']) {
      await press(container, words);
    }
    await print('find', './src/clock.js\n');
    await frames(10);
    const words = contrastOf(container).map((each) => each.words);
    expect(words).toEqual(
      expect.arrayContaining([
        'You approved this',
        'You declined this',
        'Waiting for your approval',
        'Running…',
        '1m 0s',
      ]),
    );
    expect(poor()).toEqual([]);
    // The marks themselves: three to one, as WCAG asks of a graphic.
    const marked = [...container.querySelectorAll<HTMLElement>('.cui-log-ring, [data-mark] > svg')];
    expect(marked.length).toBeGreaterThan(2);
    for (const mark of marked) {
      const probe = document.createElement('span');
      probe.textContent = 'mark';
      probe.style.color = getComputedStyle(mark).color;
      mark.parentElement?.append(probe);
      const [least] = contrastOf(probe.parentElement ?? probe).filter(
        ({ words: said }) => said === 'mark',
      );
      expect(least?.ratio).toBeGreaterThan(3);
      probe.remove();
    }
  });

  it('says what was declined whole in a narrow pane, and cuts the label', async () => {
    const { container } = await render(
      <div style={{ width: 360, height: 700 }}>
        <ConversationTimeline
          projection={declinedTurn}
          status="live"
          workspaceRoot={WORKSPACE_ROOT}
        />
      </div>,
    );
    await frames();
    await press(container, '1 declined');
    const own = line(container, FIND);
    const declined = own.querySelector<HTMLElement>('.cui-log-outcome');
    expect(declined?.scrollWidth).toBeLessThanOrEqual((declined?.clientWidth ?? 0) + 1);
    const label = own.querySelector<HTMLElement>('.cui-log-label');
    expect(label?.scrollWidth).toBeGreaterThan(label?.clientWidth ?? 0);
  });

  it('fits a narrow pane', async () => {
    clock(120);
    const ui = (
      <div style={{ width: 360, height: 700 }}>
        <ConversationTimeline
          projection={turn(
            [
              why,
              doing('a', 'Run the whole suite with the test clock', { at: 1 }),
              find(),
              mayFind('waiting'),
            ],
            requestOf('may-find'),
          )}
          status="live"
          workspaceRoot={WORKSPACE_ROOT}
        />
      </div>
    );
    const { container } = await render(ui, {});
    await frames();
    const inSight = (element: Element | null | undefined) => {
      const outer = container.querySelector('.cui-timeline')?.getBoundingClientRect();
      const box = element?.getBoundingClientRect();
      if (box === undefined || outer === undefined) return false;
      return box.width > 0 && box.right <= outer.right && box.left >= outer.left;
    };
    await press(container, 'Run the whole suite');
    const list = container.querySelector<HTMLElement>('.cui-timeline');
    expect(list?.scrollWidth).toBe(list?.clientWidth);
    expect(inSight(line(container, 'Run the whole suite').querySelector('.cui-log-ran'))).toBe(
      true,
    );
    const waits = line(container, FIND).querySelector<HTMLElement>('.cui-log-waiting');
    expect(inSight(waits)).toBe(true);
    expect(waits?.scrollWidth).toBeLessThanOrEqual((waits?.clientWidth ?? 0) + 1);
    const label = line(container, FIND).querySelector('.cui-log-label');
    expect(label?.getBoundingClientRect().width).toBeGreaterThan(60);
  });
});
