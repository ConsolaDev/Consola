/**
 * Subagents in a real page: their rows, rings and groups, opening one and coming back to its row,
 * and the view of a subagent's own thread. What an agent wrote is text throughout.
 */
import { ProviderDriverKind } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection, ThreadId } from '@consola/conversation';
import { act, useState } from 'react';
import { commands as pageCommands, userEvent } from 'vite-plus/test/browser';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { FIXTURE_AT, HOSTILE_MARKDOWN } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import {
  agentItem,
  agentRecord,
  agentThread,
  TASK,
  threadIdOf,
  withRecords,
} from '../testing/subagents.ts';
import type { AgentOptions } from '../testing/subagents.ts';
import { answer, command, prompt, run, RUN_1, threadOf, WORKSPACE_ROOT } from '../testing/turns.ts';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import type { ConversationTimelineProps } from '../timeline/ConversationTimeline.tsx';
import { forgetPlaces } from './places.ts';
import { RING_CLOSING_MS, SubagentAvatar } from './SubagentAvatar.tsx';
import { CONVERSATION_WAITS } from './SubagentBar.tsx';
import { SubagentStage } from './SubagentStage.tsx';
import { SubagentView } from './SubagentView.tsx';
import type { SubagentViewProps } from './SubagentView.tsx';

const commands = pageCommands as unknown as { reduceMotion(reduce: boolean): Promise<void> };
const CLAUDE = ProviderDriverKind.make('claudeAgent');
const START = FIXTURE_AT.epochMilliseconds;

afterEach(async () => {
  vi.useRealTimers();
  forgetPlaces();
  await commands.reduceMotion(false);
});

/** A thread whose turn runs, with these subagents in it, each with the thread's record of it. */
function parentOf(
  agents: Readonly<Record<string, AgentOptions>>,
  { before = [] }: { readonly before?: Parameters<typeof threadOf>[0] } = {},
): OrchestrationV2ThreadProjection {
  const items = Object.entries(agents).map(([id, options]) => agentItem(id, options));
  return withRecords(
    threadOf([prompt('ask', 'Look at the tests.'), ...before, ...items], [run(RUN_1, 'running')]),
    items.map((item, index) => agentRecord(item, Object.values(agents)[index])),
  );
}

const draw = async (
  projection: OrchestrationV2ThreadProjection,
  props: Partial<ConversationTimelineProps> = {},
  options: { appearance?: Appearance; height?: number } = {},
) => {
  const ui = (next: OrchestrationV2ThreadProjection, more: Partial<ConversationTimelineProps>) => (
    <ConversationTimeline
      projection={next}
      status="live"
      workspaceRoot={WORKSPACE_ROOT}
      {...props}
      {...more}
    />
  );
  const view = await render(ui(projection, {}), options);
  await frames();
  return {
    container: view.container,
    redraw: async (
      next: OrchestrationV2ThreadProjection,
      more: Partial<ConversationTimelineProps> = {},
    ) => {
      await view.rerender(ui(next, more));
      await frames();
    },
  };
};

const one = <E extends Element = HTMLElement>(container: ParentNode, selector: string): E => {
  const found = container.querySelector<E>(selector);
  if (found === null) throw new Error(`Nothing is ${selector}.`);
  return found;
};
const all = (container: ParentNode, selector: string) => [
  ...container.querySelectorAll<HTMLElement>(selector),
];
const rowOf = (container: ParentNode) => one(container, '.cui-agent-row');
const avatarOf = (container: ParentNode) => one(container, '.cui-agent-avatar');
const lineOf = (container: ParentNode) =>
  one(container, '.cui-agent-now > :not(.cui-agent-now-out)').textContent;
const click = async (element: HTMLElement) => {
  await act(async () => element.click());
  await frames();
};
const key = (keys: string) => act(() => userEvent.keyboard(keys));
const later = (milliseconds: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
/**
 * Holds the page's clock half a second into a second, so a time said does not hang on when in its
 * second the test runs (the work log's clock counts whole seconds). Answers that time.
 */
const holdClock = (): number => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const now = Math.floor(Date.now() / 1000) * 1000 + 500;
  vi.setSystemTime(now);
  return now;
};
/** Draws the list as where scrollbars take no room (macOS's own), whatever the test's browser does. */
const withoutScrollbar = async (container: ParentNode) => {
  one(container, '.cui-timeline').style.setProperty('--cui-scrollbar', '0px');
  await frames();
};
/** The names of the animations that run in `element`. */
const moving = (element: Element): string[] =>
  element
    .getAnimations({ subtree: true })
    .map((each) => ('animationName' in each ? String(each.animationName) : 'transition'));

describe('a subagent’s row', () => {
  it('says its title, what it does and how long it has run, and ticks', async () => {
    const now = holdClock();
    const { container } = await draw(
      parentOf({
        one: {
          title: 'Subagent: Find timers',
          progress: `Reading ${WORKSPACE_ROOT}/src/clock.ts`,
          from: now - 64_500,
        },
      }),
    );
    expect(one(container, '.cui-agent-title').textContent).toBe('Find timers');
    expect(lineOf(container)).toBe('Reading src/clock.ts');
    expect(one(container, '.cui-agent-end').textContent).toBe('1m 04s');
    expect(getComputedStyle(one(container, '.cui-agent-end > span')).fontVariantNumeric).toBe(
      'tabular-nums',
    );
    vi.setSystemTime(now + 1000);
    await later(1200);
    expect(one(container, '.cui-agent-end').textContent).toBe('1m 05s');
  });

  it('starts its words where a log line’s start, and keeps the times in a column', async () => {
    const { container } = await draw(
      parentOf(
        { one: { from: START, status: 'completed', to: START + 9000 } },
        { before: [command('before', 'git status', { at: 1 })] },
      ),
    );
    await withoutScrollbar(container);
    const left = (selector: string) => one(container, selector).getBoundingClientRect().left;
    const right = (selector: string) => one(container, selector).getBoundingClientRect().right;
    expect(left('.cui-agent-title')).toBeCloseTo(left('.cui-log-label'), 0);
    expect(right('.cui-agent-row .cui-log-chevron')).toBeCloseTo(
      right('.cui-log-line .cui-log-chevron'),
      0,
    );
  });

  it('says every status in words, beside its ring', async () => {
    for (const [status, word] of [
      ['pending', 'Queued'],
      ['running', 'Working'],
      ['waiting', 'Waiting'],
      ['idle', 'Idle'],
      ['completed', 'Done'],
      ['failed', 'Failed'],
      ['interrupted', 'Stopped'],
    ] as const) {
      const { container } = await draw(parentOf({ one: { status } }));
      expect(lineOf(container)).toBe(word);
      expect(rowOf(container).getAttribute('aria-description')).toBe(word);
    }
  });

  it('is cut on its line, whole in the page, in a narrow pane', async () => {
    const title = 'Explore every suite and say which of them wait on a real timer or a real clock';
    const view = await draw(
      parentOf({ one: { title, progress: `Reading src/${'deep/'.repeat(20)}clock.test.ts` } }),
    );
    view.container.style.width = '360px';
    await frames();
    const drawn = one(view.container, '.cui-agent-title');
    expect(drawn.textContent).toBe(title);
    expect(drawn.scrollWidth).toBeGreaterThan(drawn.clientWidth);
    const tail = one(view.container, '.cui-agent-now-tail');
    expect(tail.textContent).toBe('/clock.test.ts');
    expect(tail.scrollWidth).toBeLessThanOrEqual(tail.clientWidth + 1);
    const row = rowOf(view.container).getBoundingClientRect();
    expect(row.left).toBeGreaterThanOrEqual(0);
    expect(row.right).toBeLessThanOrEqual(360);
  });

  it('draws a title and words of an agent’s as text', async () => {
    const { container } = await draw(
      parentOf({
        one: {
          title: HOSTILE_MARKDOWN,
          status: 'completed',
          result: `[x](javascript:x) <b>hi</b>`,
        },
      }),
    );
    const row = rowOf(container);
    expect(row.querySelector('script, img, iframe, a, b, form, style')).toBeNull();
    expect(one(container, '.cui-agent-title').textContent).toContain('<script>');
    expect(lineOf(container)).toContain('<b>hi</b>');
    expect(globalThis).not.toHaveProperty('__conversationUiPwned');
  });

  it('draws no character that does not show, nor one that turns the text round', async () => {
    const { container } = await draw(
      parentOf({
        one: {
          title: 'Find\u202e \u200btimers\n\nnow',
          progress: 'Read\u202eing a\u2066.ts',
          model: 'opus\u202e',
        },
      }),
      { onOpenSubagent: () => {} },
    );
    expect(one(container, '.cui-agent-title').textContent).toBe('Find timers now');
    expect(lineOf(container)).toBe('Reading a.ts');
    expect(rowOf(container).getAttribute('aria-label')).toBe('Open Find timers now');
    expect(rowOf(container).getAttribute('aria-description')).toBe('Working. Reading a.ts');
  });

  it('keeps its columns in a pane wider than its items, whatever a scrollbar takes', async () => {
    const { container } = await draw(parentOf({ one: {} }));
    const list = one(container, '.cui-timeline');
    list.style.width = '1000px';
    for (const room of ['0px', '15px']) {
      list.style.setProperty('--cui-scrollbar', room);
      await frames();
      const column = one(container, '.cui-item').getBoundingClientRect();
      const row = rowOf(container).getBoundingClientRect();
      expect(column.left - row.left).toBeCloseTo(12, 0);
      expect(one(container, '.cui-agent-title').getBoundingClientRect().left).toBeCloseTo(
        column.left + 24,
        0,
      );
    }
  });

  it('stays in a narrow list whose scrollbar takes the rows’ gutter', async () => {
    const { container } = await draw(parentOf({ a: { progress: 'Reading a.ts' }, b: {} }));
    container.style.width = '360px';
    await click(rowOf(container));
    const list = one(container, '.cui-timeline');
    for (const room of ['0px', '10px', '15px']) {
      list.style.setProperty('--cui-scrollbar', room);
      await frames();
      expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
      for (const row of all(container, '.cui-agent-row, .cui-agent-box')) {
        expect(row.getBoundingClientRect().left).toBeGreaterThanOrEqual(
          list.getBoundingClientRect().left,
        );
      }
    }
  });

  it('reads in both appearances', async () => {
    for (const appearance of ['light', 'dark'] as const) {
      const { container } = await draw(parentOf({ one: {} }), {}, { appearance });
      const title = getComputedStyle(one(container, '.cui-agent-title')).color;
      const page = getComputedStyle(one(container, '.radix-themes')).backgroundColor;
      expect(title).not.toBe(page);
    }
  });

  it('changes its line in place, the old words leaving as the new ones come', async () => {
    const working = (progress: string) => parentOf({ one: { progress, from: START } });
    const view = await draw(working('Reading a.ts'));
    const before = rowOf(view.container).getBoundingClientRect();
    await later(500);
    await view.redraw(working('Reading b.ts'));
    await later(20);
    expect(lineOf(view.container)).toBe('Reading b.ts');
    expect(one(view.container, '.cui-agent-now-out').getAttribute('aria-hidden')).toBe('true');
    expect(rowOf(view.container).getBoundingClientRect().height).toBe(before.height);
    await later(400);
    expect(view.container.querySelector('.cui-agent-now-out')).toBeNull();
  });

  it('shows words that change too fast at a pace that can be read', async () => {
    const working = (progress: string) => parentOf({ one: { progress, from: START } });
    const view = await draw(working('first'));
    await view.redraw(working('second'));
    await later(20);
    await view.redraw(working('third'));
    await view.redraw(working('fourth'));
    expect(lineOf(view.container)).toBe('second');
    await later(600);
    expect(lineOf(view.container)).toBe('fourth');
  });

  it('keeps its time and its line in a record that was cut off, and nothing moves', async () => {
    const { container } = await draw(parentOf({ one: { progress: 'Reading', from: START } }), {
      status: undefined,
    });
    expect(lineOf(container)).toBe('Not finished · Reading');
    expect(one(container, '.cui-agent-end').textContent).toBe('');
    expect(avatarOf(container).dataset.state).toBe('unfinished');
    expect(moving(avatarOf(container))).toEqual([]);
  });
});

describe('the ring', () => {
  const statusOf = (status: AgentOptions['status']) => parentOf({ one: { status, from: START } });

  it('travels while a subagent works, and is still otherwise', async () => {
    for (const [status, travels] of [
      ['pending', false],
      ['running', true],
      ['waiting', false],
      ['idle', false],
      ['completed', false],
      ['failed', false],
      ['interrupted', false],
    ] as const) {
      const { container } = await draw(statusOf(status));
      expect(moving(avatarOf(container)).includes('cui-agent-turn')).toBe(travels);
    }
  });

  it('closes once as a subagent is seen to finish, then rests with its check', async () => {
    const view = await draw(statusOf('running'));
    await view.redraw(statusOf('completed'));
    const avatar = avatarOf(view.container);
    expect(avatar.hasAttribute('data-closing')).toBe(true);
    expect(moving(avatar)).toEqual(expect.arrayContaining(['transition', 'cui-agent-badge']));
    // What the timer changes is drawn as the wait ends, and the ring dims after that.
    await later(RING_CLOSING_MS + 100);
    expect(avatar.hasAttribute('data-closing')).toBe(false);
    await later(500);
    expect(moving(avatar)).toEqual([]);
    expect(avatar.querySelector('.cui-agent-badge')).not.toBeNull();
    expect(getComputedStyle(one(avatar, '.cui-agent-arc')).strokeDasharray).toBe('100px, 0px');
    // Drawn again with nothing new, it stays at rest.
    await view.redraw(statusOf('completed'));
    expect(avatar.hasAttribute('data-closing')).toBe(false);
  });

  it('plays nothing for one drawn already done, nor for one that comes back into sight', async () => {
    const first = await draw(statusOf('completed'));
    expect(moving(avatarOf(first.container))).toEqual([]);
    expect(avatarOf(first.container).hasAttribute('data-closing')).toBe(false);

    // It finishes out of sight, and is drawn anew.
    const working = await draw(statusOf('running'));
    await working.redraw(threadOf([prompt('ask', 'Look.')], [run(RUN_1, 'running')]));
    expect(working.container.querySelector('.cui-agent-avatar')).toBeNull();
    await working.redraw(statusOf('completed'));
    expect(avatarOf(working.container).hasAttribute('data-closing')).toBe(false);
    expect(moving(avatarOf(working.container))).toEqual([]);
  });

  it('celebrates nothing for one that failed or was stopped', async () => {
    for (const status of ['failed', 'interrupted'] as const) {
      const view = await draw(statusOf('running'));
      await view.redraw(statusOf(status));
      const avatar = avatarOf(view.container);
      expect(avatar.hasAttribute('data-closing')).toBe(false);
      expect(moving(avatar).filter((name) => name.startsWith('cui-'))).toEqual([]);
      expect(avatar.querySelector('.cui-agent-badge') !== null).toBe(status === 'failed');
    }
  });

  it('moves nothing for a person who prefers less motion', async () => {
    await commands.reduceMotion(true);
    const view = await draw(statusOf('running'));
    expect(moving(avatarOf(view.container))).toEqual([]);
    await view.redraw(parentOf({ one: { status: 'completed', result: 'Two.', from: START } }));
    await later(40);
    expect(moving(rowOf(view.container))).toEqual([]);
    expect(lineOf(view.container)).toBe('Two.');
    expect(getComputedStyle(one(view.container, '.cui-agent-arc')).strokeDasharray).toBe(
      '100px, 0px',
    );
  });

  it('stands alone outside a conversation, hidden from a screen reader', async () => {
    const { container } = await render(
      <SubagentAvatar driver={CLAUDE} size={18} status="running" />,
    );
    const avatar = avatarOf(container);
    expect(avatar.getBoundingClientRect()).toMatchObject({ width: 18, height: 18 });
    expect(avatar.getAttribute('aria-hidden')).toBe('true');
    expect(moving(avatar)).toContain('cui-agent-turn');
  });
});

describe('opening a subagent', () => {
  it('opens its thread, with a press or a key', async () => {
    const opened: ThreadId[] = [];
    const { container } = await draw(
      parentOf({ one: { title: 'Find timers', progress: 'Reading a.ts' } }),
      { onOpenSubagent: (threadId) => opened.push(threadId) },
    );
    const row = rowOf(container);
    expect(row.getAttribute('aria-label')).toBe('Open Find timers');
    expect(row.getAttribute('aria-description')).toBe('Working. Reading a.ts');
    expect(row.hasAttribute('aria-expanded')).toBe(false);
    await click(row);
    row.focus();
    await key('{Enter}');
    expect(opened).toEqual([threadIdOf('one'), threadIdOf('one')]);
    expect(container.textContent).not.toContain('Its task');
  });

  it('opens its task and answer in place where the app opens no thread', async () => {
    const { container } = await draw(
      parentOf({ one: { title: 'Find timers', status: 'completed', result: 'Two **sleep**.' } }),
    );
    const row = rowOf(container);
    expect(row.getAttribute('aria-label')).toBe('Find timers');
    expect(row.getAttribute('aria-expanded')).toBe('false');
    row.focus();
    await key('{Enter}');
    await frames();
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Its task');
    expect(one(container, '.cui-log-body strong').textContent).toBe('sleep');
    // What it answered is said below, not twice.
    expect(lineOf(container)).toBe('Done');
    await key('{Enter}');
    await frames();
    expect(container.textContent).not.toContain('Its task');
  });

  it('opens in place where the subagent has no thread of its own here', async () => {
    const onOpenSubagent = vi.fn();
    const { container } = await draw(parentOf({ one: { opens: false } }), { onOpenSubagent });
    await click(rowOf(container));
    expect(onOpenSubagent).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Its task');
  });

  it('shows a card of its model, status and words once the pointer rests on it', async () => {
    const { container } = await draw(
      parentOf({
        one: {
          title: 'Find <b>timers</b>',
          status: 'completed',
          result: 'Two tests sleep.',
          model: 'claude-opus-5-5',
          from: START,
          to: START + 65_000,
        },
      }),
      { onOpenSubagent: () => {} },
    );
    await userEvent.hover(rowOf(container));
    await vi.waitFor(() => one(document, '.cui-agent-card'), { timeout: 3000 });
    const card = one(document, '.cui-agent-card');
    expect(card.classList.contains('consola-conversation')).toBe(true);
    expect(card.textContent).toContain('Find <b>timers</b>');
    expect(card.querySelector('b')).toBeNull();
    expect(card.textContent).toContain('Claude Opus 5.5');
    expect(one(card, '.cui-agent-card-word').textContent).toBe('Done');
    expect(card.textContent).toContain('1m 05s');
    expect(card.textContent).toContain('Two tests sleep.');
    await userEvent.unhover(rowOf(container));
    await vi.waitFor(() => expect(document.querySelector('.cui-agent-card')).toBeNull());
  });
});

describe('subagents started together', () => {
  const group = (third: AgentOptions['status'] = 'running') =>
    parentOf({
      a: { title: 'Read a', status: 'running', from: Date.now() - 30_500 },
      b: { title: 'Read b', status: 'completed', from: START, to: START + 9000, result: 'Fine.' },
      c: { title: 'Read c', status: third, from: START, to: START + 4000 },
      d: { title: 'Read d', status: 'failed', from: START, to: START + 4000 },
    });

  it('are one closed row: their avatars, how many there are and how they stand', async () => {
    const { container } = await draw(group());
    const row = rowOf(container);
    expect(all(container, '.cui-agent-row').length).toBe(1);
    expect(all(row, '.cui-agent-avatar').map((each) => each.dataset.state)).toEqual([
      'working',
      'done',
      'working',
    ]);
    expect(row.querySelector('.cui-agent-badge')).toBeNull();
    expect(one(row, '.cui-agent-more').textContent).toBe('+1');
    expect(row.getAttribute('aria-label')).toBe('4 subagents');
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.getAttribute('aria-description')).toBe('2 working, 1 done, 1 failed');
    expect(lineOf(row)).toBe('2 working · 1 done · 1 failed');
  });

  it('open to a row each in one box, with their times under the group’s', async () => {
    const onOpenSubagent = vi.fn();
    const { container } = await draw(group(), { onOpenSubagent });
    await withoutScrollbar(container);
    rowOf(container).focus();
    await key(' ');
    await frames();
    const box = one(container, '.cui-agent-box');
    expect(box.tagName).toBe('UL');
    expect(rowOf(container).getAttribute('aria-controls')).toBe(box.id);
    const rows = all(box, '.cui-agent-row');
    expect(rows.map((each) => one(each, '.cui-agent-title').textContent)).toEqual([
      'Read a',
      'Read b',
      'Read c',
      'Read d',
    ]);
    const edge = (row: ParentNode, selector: string) => one(row, selector).getBoundingClientRect();
    for (const row of rows) {
      expect(edge(row, '.cui-agent-end > span').right).toBeCloseTo(
        edge(rowOf(container), '.cui-agent-end > span').right,
        0,
      );
      expect(edge(row, '.cui-agent-avatar').left).toBeCloseTo(
        edge(rowOf(container), '.cui-agent-avatar').left,
        0,
      );
    }
    await click(rows[1] ?? rowOf(container));
    expect(onOpenSubagent).toHaveBeenCalledWith(threadIdOf('b'));
  });

  it('open a row’s task and answer inside the box where no thread opens', async () => {
    const { container } = await draw(group());
    await click(rowOf(container));
    const second = all(container, '.cui-agent-box .cui-agent-row')[1] ?? rowOf(container);
    await click(second);
    expect(second.getAttribute('aria-expanded')).toBe('true');
    expect(one(container, '.cui-agent-box').textContent).toContain('Its answer');
  });

  it('stay open as they go on, and each ring closes as its subagent is done', async () => {
    const view = await draw(group('running'));
    await click(rowOf(view.container));
    await view.redraw(group('completed'));
    expect(rowOf(view.container).getAttribute('aria-expanded')).toBe('true');
    expect(lineOf(rowOf(view.container))).toBe('1 working · 2 done · 1 failed');
    expect(all(view.container, '.cui-agent-avatar[data-closing]').length).toBe(2);
  });
});

/** An app around a conversation and its subagents, as the desktop wires them. */
function App({ projection }: { readonly projection: OrchestrationV2ThreadProjection }) {
  const [shown, setShown] = useState<ThreadId | null>(null);
  const [back, setBack] = useState<ThreadId | undefined>(undefined);
  const id = shown?.replace('thread-', '') ?? '';
  return (
    <SubagentStage depth={shown === null ? 0 : 1} viewKey={shown ?? 'conversation'}>
      {shown === null ? (
        <ConversationTimeline
          onOpenSubagent={setShown}
          onReturned={() => setBack(undefined)}
          projection={projection}
          returnToSubagent={back}
          status="live"
        />
      ) : (
        <SubagentView
          agent={null}
          driver={CLAUDE}
          onOpenParent={() => {
            setBack(shown);
            setShown(null);
          }}
          parentTitle="Fix the flaky test"
          takeFocus
          threadId={shown}
          timeline={{ projection: agentThread(id, [], { from: START }), status: 'live' }}
          title="Find timers"
        />
      )}
    </SubagentStage>
  );
}

const manyLines = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) =>
    answer(`line-${from + index}`, `Line ${from + index}, which says something.`, {
      at: from + index,
    }),
  );

describe('going back', () => {
  const longThread = () => {
    const agent = agentItem('one', { title: 'Find timers', from: START });
    return withRecords(
      threadOf(
        [prompt('ask', 'Look.'), ...manyLines(0, 60), agent, ...manyLines(100, 160)],
        [run(RUN_1, 'running')],
      ),
      [agentRecord(agent)],
    );
  };
  const scrollerOf = (container: ParentNode) => one(container, '.cui-timeline');

  it('returns to where the conversation was, with the row lit and the keyboard on it', async () => {
    const { container } = await render(<App projection={longThread()} />, { height: 500 });
    await frames(8);
    // Up to the subagent's row, away from the end.
    for (let step = 0; step < 60 && container.querySelector('.cui-agent-row') === null; step += 1) {
      await act(async () => {
        scrollerOf(container).scrollTop -= 200;
      });
      await frames(2);
    }
    await act(async () => rowOf(container).scrollIntoView({ block: 'center' }));
    await frames(6);
    const before = scrollerOf(container).scrollTop;
    const rowTop = rowOf(container).getBoundingClientRect().top;
    await click(rowOf(container));

    expect(one(container, '.cui-agent-stage').dataset.way).toBe('in');
    expect(document.activeElement?.className).toBe('cui-agent-of-button');
    await key('{Enter}');
    await frames(8);

    expect(one(container, '.cui-agent-stage').dataset.way).toBe('back');
    expect(scrollerOf(container).scrollTop).toBeCloseTo(before, 0);
    expect(rowOf(container).getBoundingClientRect().top).toBeCloseTo(rowTop, 0);
    expect(document.activeElement).toBe(rowOf(container));
    expect(rowOf(container).hasAttribute('data-lit')).toBe(true);
    expect(document.querySelector('.cui-agent-card')).toBeNull();
    await vi.waitFor(() => expect(rowOf(container).hasAttribute('data-lit')).toBe(false), {
      timeout: 4000,
    });
  });

  it('keeps the row in sight in a short conversation that grew meanwhile', async () => {
    const agent = agentItem('one', { title: 'Find timers', from: START });
    const thread = (after: Parameters<typeof threadOf>[0]) =>
      withRecords(threadOf([prompt('ask', 'Look.'), agent, ...after], [run(RUN_1, 'running')]), [
        agentRecord(agent),
      ]);
    const tall = Array.from({ length: 40 }, (_, index) => `Line ${index} of the answer.`).join(
      '\n\n',
    );
    const { container, rerender } = await render(<App projection={thread([])} />, { height: 400 });
    await frames(4);
    await click(rowOf(container));
    // While the person is in the subagent, an answer far taller than the list comes.
    await rerender(<App projection={thread([answer('end', tall, { at: 60 })])} />);
    await key('{Enter}');
    await frames(8);

    const list = scrollerOf(container);
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight * 2);
    expect(document.activeElement).toBe(rowOf(container));
    const row = rowOf(container).getBoundingClientRect();
    expect(row.top).toBeGreaterThanOrEqual(list.getBoundingClientRect().top);
    expect(row.bottom).toBeLessThanOrEqual(list.getBoundingClientRect().bottom);
    // Away from the end, it says so.
    expect(container.querySelector('.cui-to-end')).not.toBeNull();
  });

  it('follows the end again in a conversation that is at it', async () => {
    const agent = agentItem('one', { title: 'Find timers', from: START });
    const thread = (after: Parameters<typeof threadOf>[0]) =>
      withRecords(threadOf([prompt('ask', 'Look.'), agent, ...after], [run(RUN_1, 'running')]), [
        agentRecord(agent),
      ]);
    const { container, rerender } = await render(<App projection={thread([])} />, { height: 400 });
    await frames(4);
    await click(rowOf(container));
    await key('{Enter}');
    await frames(8);
    await rerender(<App projection={thread(manyLines(100, 130))} />);
    await frames(8);
    const list = scrollerOf(container);
    expect(list.scrollHeight - list.scrollTop - list.clientHeight).toBeLessThanOrEqual(2);
  });

  it('finds the row in a conversation that was never drawn, and says once that it has', async () => {
    const onReturned = vi.fn();
    const view = await draw(
      longThread(),
      { onOpenSubagent: () => {}, onReturned, returnToSubagent: threadIdOf('one') },
      { height: 500 },
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(rowOf(view.container)));
    const row = rowOf(view.container).getBoundingClientRect();
    const list = scrollerOf(view.container).getBoundingClientRect();
    expect(row.top).toBeGreaterThanOrEqual(list.top);
    expect(row.bottom).toBeLessThanOrEqual(list.bottom);
    expect(onReturned).toHaveBeenCalledTimes(1);
    // Left as it is by the app, it takes the keyboard no second time.
    (document.activeElement as HTMLElement).blur();
    await view.redraw(longThread());
    expect(document.activeElement).not.toBe(rowOf(view.container));
  });

  it('lights a closed group’s own row for one of its subagents', async () => {
    const { container } = await draw(parentOf({ a: {}, b: {} }), {
      onOpenSubagent: () => {},
      returnToSubagent: threadIdOf('b'),
    });
    expect(document.activeElement).toBe(rowOf(container));
    expect(rowOf(container).getAttribute('aria-label')).toBe('2 subagents');
    expect(rowOf(container).hasAttribute('data-lit')).toBe(true);
  });

  it('goes to the list itself where the subagent has no row any more', async () => {
    const onReturned = vi.fn();
    const { container } = await draw(parentOf({ a: {} }), {
      onReturned,
      returnToSubagent: threadIdOf('gone'),
    });
    expect(document.activeElement).toBe(scrollerOf(container));
    expect(onReturned).toHaveBeenCalledTimes(1);
  });

  it('opens at its end, as ever, when nobody comes back', async () => {
    const { container } = await draw(longThread(), {}, { height: 500 });
    await frames(8);
    const list = scrollerOf(container);
    expect(list.scrollHeight - list.scrollTop - list.clientHeight).toBeLessThanOrEqual(2);
    expect(container.contains(document.activeElement)).toBe(false);
  });
});

describe('a subagent’s own view', () => {
  const view = (props: Partial<SubagentViewProps> = {}) => (
    <SubagentView
      agent={{
        status: 'running',
        startedAt: { epochMilliseconds: Date.now() - 64_500 },
        completedAt: null,
      }}
      driver={CLAUDE}
      effortLabel="High"
      modelLabel="Opus 5.5"
      onOpenParent={() => {}}
      parentTitle="Fix the flaky test"
      providerName="Claude"
      threadId={threadIdOf('one')}
      timeline={{
        projection: agentThread('one', [command('a', 'ls', { status: 'running', at: 1 })], {
          from: Date.now() - 64_500,
        }),
        status: 'live',
      }}
      title="Find timers"
      {...props}
    />
  );

  it('says whose it is, its task and how it stands, with nothing to write in', async () => {
    holdClock();
    const { container } = await render(view());
    await frames();
    expect(one(container, '.cui-agent-of-button').textContent).toBe(
      'Subagent of·Fix the flaky test',
    );
    expect(one(container, 'section.cui-timeline').getAttribute('aria-label')).toBe('Find timers');
    expect(container.textContent).toContain('Working for 1m 4s');
    const bar = one(container, '.cui-agent-bar');
    expect(one(bar, '.cui-agent-bar-who').textContent).toBe('Opus 5.5High');
    expect(one(bar, '.cui-agent-bar-status').textContent).toBe('Working 1m 4s');
    expect(one(bar, '[role="status"]').textContent).toBe('Subagent: Working');
    expect(bar.textContent).toContain('Runs on its own');
    expect(container.querySelector('textarea, input, [contenteditable]')).toBeNull();
    // As wide as the composer, whose place it takes.
    expect(one(container, '.cui-composer-card')).toBe(bar);
  });

  it('keeps its task to one line until it is opened, and draws it as Markdown', async () => {
    const { container } = await render(
      view({
        timeline: {
          projection: agentThread('one', [], { from: START }),
          status: 'live',
        },
      }),
    );
    await frames();
    const line = one(container, '.cui-agent-task-line');
    expect(line.textContent).toBe('TaskFind timers');
    expect(container.textContent).not.toContain('Its scripts');
    line.focus();
    await key('{Enter}');
    await frames();
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(all(container, '.cui-agent-task-text li').length).toBe(2);
    expect(TASK).toContain('Its scripts');
    expect(container.textContent).not.toContain('Sent by');
  });

  it('goes back from the line at the top and from the bar', async () => {
    const onOpenParent = vi.fn();
    const { container } = await render(view({ onOpenParent }));
    await frames();
    await click(one(container, '.cui-agent-of-button'));
    await click(one(container, '.cui-agent-bar-button'));
    expect(onOpenParent).toHaveBeenCalledTimes(2);
  });

  it('says that the conversation waits for an answer, and opens it', async () => {
    const onAnswer = vi.fn();
    const onOpenParent = vi.fn();
    const { container, rerender } = await render(view({ onOpenParent }));
    await frames();
    const told = () => one(container, '.cui-agent-foot > [role="status"]').textContent;
    expect(container.querySelector('.cui-agent-waits')).toBeNull();
    expect(told()).toBe('');

    await rerender(view({ onOpenParent, onAnswer }));
    await frames();
    expect(one(container, '.cui-agent-waits-words').textContent).toBe(CONVERSATION_WAITS);
    expect(told()).toBe(`${CONVERSATION_WAITS}.`);
    // Attached to the bar, and within its width, once it has come in.
    await Promise.all(
      one(container, '.cui-agent-waits')
        .getAnimations()
        .map((each) => each.finished),
    );
    const strip = one(container, '.cui-agent-waits').getBoundingClientRect();
    const bar = one(container, '.cui-agent-bar').getBoundingClientRect();
    expect(strip.bottom).toBeCloseTo(bar.top + 1, 0);
    expect(strip.width).toBeLessThan(bar.width);
    // It takes no keyboard as it comes.
    expect(container.contains(document.activeElement)).toBe(false);
    await click(one(container, '.cui-agent-waits-button'));
    expect(onAnswer).toHaveBeenCalledOnce();
    expect(onOpenParent).not.toHaveBeenCalled();
  });

  it('takes the keyboard to the way back only when asked, and once', async () => {
    const quiet = await render(view());
    await frames();
    expect(quiet.container.contains(document.activeElement)).toBe(false);
    const asked = await render(view({ takeFocus: true }));
    await frames();
    const back = one(asked.container, '.cui-agent-of-button');
    expect(document.activeElement).toBe(back);
    back.blur();
    await asked.rerender(view({ takeFocus: true, title: 'Find the timers' }));
    expect(document.activeElement).not.toBe(back);
  });

  it('takes the keyboard to its list where the app shows it again', async () => {
    const { container, rerender } = await render(
      view({ timeline: { projection: agentThread('one', [], { from: START }), autoFocus: true } }),
    );
    await frames();
    const list = one(container, 'section.cui-timeline');
    expect(document.activeElement).toBe(list);
    // Once, as it mounts.
    list.blur();
    await rerender(
      view({ timeline: { projection: agentThread('one', [], { from: START }), autoFocus: true } }),
    );
    expect(document.activeElement).not.toBe(list);
  });

  it('says that it loads under the way back, which stays where it is', async () => {
    const { container, rerender } = await render(view({ agent: null, timeline: null }));
    await frames();
    const top = one(container, '.cui-agent-of').getBoundingClientRect().top;
    expect(container.textContent).toContain('Loading the conversation…');
    expect(one(container, '.cui-agent-bar-status').textContent).toBe('Starting');
    await rerender(view());
    await frames();
    expect(one(container, '.cui-agent-of').getBoundingClientRect().top).toBe(top);
  });

  it('draws the task it is handed where its thread holds no message of it', async () => {
    const thread = agentThread('one', [answer('say', 'On it.', { at: 2 })], { from: START });
    const untold = {
      ...thread,
      visibleTurnItems: thread.visibleTurnItems.filter(({ item }) => item.type !== 'user_message'),
    };
    const { container } = await render(
      view({ task: 'Look at **every** test.', timeline: { projection: untold, status: 'live' } }),
    );
    await frames();
    await click(one(container, '.cui-agent-task-line'));
    expect(one(container, '.cui-agent-task-text strong').textContent).toBe('every');
  });

  it('stays at work until its answer lands, then folds over it', async () => {
    const steps = [command('a', 'ls', { at: 1 })];
    const at = (items: Parameters<typeof agentThread>[1], done: boolean) => ({
      projection: agentThread('one', items, {
        from: Date.now() - 64_500,
        ...(done ? { status: 'completed' as const, to: Date.now() } : {}),
      }),
      status: 'live' as const,
    });
    const { container, rerender } = await render(view({ timeline: at(steps, false) }));
    await rerender(view({ timeline: at(steps, true) }));
    await frames();
    expect(container.textContent).toContain('Working for');
    expect(container.textContent).not.toContain('Worked for');
    await rerender(
      view({ timeline: at([...steps, answer('end', 'Two tests.', { at: 60 })], true) }),
    );
    await frames();
    expect(container.textContent).toContain('Worked for 1m');
    expect(container.textContent).toContain('Two tests.');
    expect(container.textContent).not.toContain('Working for');
  });

  it('says why a thread its host refused is not there, and runs nothing', async () => {
    const { container } = await render(
      view({
        agent: null,
        timeline: { projection: null, status: 'failed', error: 'It is gone.' },
      }),
    );
    await frames();
    expect(container.textContent).toContain('It is gone.');
    expect(one(container, '.cui-agent-bar-status').textContent).toBe('');
    expect(moving(one(container, '.cui-agent-bar'))).toEqual([]);
  });

  it('says how it ended', async () => {
    const ended = (status: 'completed' | 'failed' | 'interrupted') => ({
      status,
      startedAt: { epochMilliseconds: START },
      completedAt: { epochMilliseconds: START + 130_000 },
    });
    const { container, rerender } = await render(view({ agent: ended('completed') }));
    const said = () => one(container, '.cui-agent-bar-status').textContent;
    expect(said()).toBe('Done in 2m 10s');
    await rerender(view({ agent: ended('failed') }));
    expect(said()).toBe('Failed 2m 10s');
    await rerender(view({ agent: ended('interrupted') }));
    expect(said()).toBe('Stopped 2m 10s');
  });

  it('opens a subagent of its own', async () => {
    const onOpenSubagent = vi.fn();
    const nested = agentItem('nested', { title: 'Read the worker' });
    const projection = withRecords(agentThread('one', [nested], { from: START }), [
      agentRecord(nested),
    ]);
    const { container } = await render(
      view({ timeline: { projection, status: 'live', onOpenSubagent } }),
    );
    await frames();
    await click(rowOf(container));
    expect(onOpenSubagent).toHaveBeenCalledWith(threadIdOf('nested'));
  });

  it('draws its names with no character that does not show', async () => {
    const { container } = await render(
      view({
        title: 'Find\u202e timers',
        parentTitle: 'Fix\u200b the\u2066 test',
        modelLabel: 'Opus\u202e 5.5',
        effortLabel: 'Hi\u200bgh',
      }),
    );
    await frames();
    expect(one(container, '.cui-agent-of-title').textContent).toBe('Fix the test');
    expect(one(container, '.cui-agent-task-title').textContent).toBe('Find timers');
    expect(one(container, 'section.cui-timeline').getAttribute('aria-label')).toBe('Find timers');
    expect(one(container, '.cui-agent-bar-who').textContent).toBe('Opus 5.5High');
  });

  it('draws its titles as text', async () => {
    const { container } = await render(
      view({ title: '<img src=x>', parentTitle: '<b>Fix</b>', modelLabel: '<i>Opus</i>' }),
    );
    await frames();
    expect(container.querySelector('.cui-agent-view :is(b, i, img)')).toBeNull();
    expect(one(container, '.cui-agent-of-title').textContent).toBe('<b>Fix</b>');
  });

  it('fits a narrow pane', async () => {
    const { container } = await render(view());
    container.style.width = '360px';
    await frames();
    const bar = one(container, '.cui-agent-bar');
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
    expect(one(bar, '.cui-agent-bar-button').getBoundingClientRect().right).toBeLessThanOrEqual(
      360,
    );
    expect(one(bar, '.cui-agent-bar-status').getBoundingClientRect().top).toBeGreaterThan(
      one(bar, '.cui-agent-bar-who').getBoundingClientRect().top,
    );
  });
});

describe('a key held down', () => {
  const thread = () => {
    const agent = agentItem('one', { title: 'Find timers', from: START });
    return withRecords(threadOf([prompt('ask', 'Look.'), agent], [run(RUN_1, 'running')]), [
      agentRecord(agent),
    ]);
  };
  const opened = (container: ParentNode) => container.querySelector('.cui-agent-view') !== null;

  it('opens a subagent once, and goes back from it once', async () => {
    const { container } = await render(<App projection={thread()} />);
    await frames();
    rowOf(container).focus();
    await key('{Enter>4}');
    await frames();
    expect(opened(container)).toBe(true);
    expect(document.activeElement?.className).toBe('cui-agent-of-button');
    await key('{/Enter}');

    await key('{Enter>4}');
    await frames(8);
    expect(opened(container)).toBe(false);
    expect(document.activeElement).toBe(rowOf(container));
    await key('{/Enter}');

    // A press of its own opens it again.
    await key('{Enter}');
    await frames();
    expect(opened(container)).toBe(true);
    one(container, '.cui-agent-bar-button').focus();
    await key('{Enter>4}');
    await frames(8);
    expect(opened(container)).toBe(false);
    await key('{/Enter}');
  });

  it('opens a group once', async () => {
    const { container } = await draw(parentOf({ a: {}, b: {} }));
    rowOf(container).focus();
    await key('{Enter>4}');
    await frames();
    expect(rowOf(container).getAttribute('aria-expanded')).toBe('true');
    await key('{/Enter}');
  });

  it('goes to what waits for an answer once', async () => {
    const onAnswer = vi.fn();
    const { container } = await render(
      <SubagentView
        agent={null}
        driver={CLAUDE}
        onAnswer={onAnswer}
        onOpenParent={() => {}}
        parentTitle="Fix the flaky test"
        threadId={threadIdOf('one')}
        timeline={null}
        title="Find timers"
      />,
    );
    await frames();
    one(container, '.cui-agent-waits-button').focus();
    await key('{Enter>4}');
    expect(onAnswer).toHaveBeenCalledOnce();
    await key('{/Enter}');
  });
});

/** A stage whose first view's button opens a second, with a button in the very same place. */
function Swap({ onPress }: { readonly onPress: () => void }) {
  const [shown, setShown] = useState(false);
  return (
    <SubagentStage depth={shown ? 1 : 0} viewKey={shown ? 'one' : 'conversation'}>
      <button
        onClick={shown ? onPress : () => setShown(true)}
        style={{ width: 200, height: 80 }}
        type="button"
      >
        {shown ? 'Send' : 'Open'}
      </button>
    </SubagentStage>
  );
}

describe('a double-click', () => {
  it('is not a press on what took the place of what it opened', async () => {
    const pressed = vi.fn();
    const { container } = await render(<Swap onPress={pressed} />);
    await frames();
    await act(() => userEvent.dblClick(one(container, 'button')));
    await frames();
    expect(one(container, 'button').textContent).toBe('Send');
    expect(pressed).not.toHaveBeenCalled();
    // A press of its own is one, and so is its double-click.
    await act(() => userEvent.click(one(container, 'button')));
    expect(pressed).toHaveBeenCalledOnce();
    await act(() => userEvent.dblClick(one(container, 'button')));
    expect(pressed).toHaveBeenCalledTimes(3);
  });

  it('is two presses where nothing has changed yet', async () => {
    const pressed = vi.fn();
    const { container } = await render(
      <SubagentStage depth={0} viewKey="conversation">
        <button onClick={pressed} type="button">
          Press
        </button>
      </SubagentStage>,
    );
    await act(() => userEvent.dblClick(one(container, 'button')));
    expect(pressed).toHaveBeenCalledTimes(2);
  });
});

describe('the stage', () => {
  const stage = (viewKey: string, depth: number) => (
    <SubagentStage depth={depth} viewKey={viewKey}>
      <p>{viewKey}</p>
    </SubagentStage>
  );
  const way = (container: ParentNode) => one(container, '.cui-agent-stage').dataset.way;

  it('slides towards what is deeper and away from it, and not at first', async () => {
    const { container, rerender } = await render(stage('conversation', 0));
    expect(way(container)).toBeUndefined();
    expect(moving(one(container, '.cui-agent-stage'))).toEqual([]);
    await rerender(stage('one', 1));
    expect(way(container)).toBe('in');
    expect(moving(one(container, '.cui-agent-stage'))).toEqual(['cui-agent-enter']);
    await rerender(stage('two', 2));
    expect(way(container)).toBe('in');
    await rerender(stage('one', 1));
    expect(way(container)).toBe('back');
    await rerender(stage('conversation', 0));
    expect(way(container)).toBe('back');
  });

  it('does not slide for a person who prefers less motion', async () => {
    await commands.reduceMotion(true);
    const { container, rerender } = await render(stage('conversation', 0));
    await rerender(stage('one', 1));
    expect(moving(one(container, '.cui-agent-stage'))).toEqual([]);
  });
});
