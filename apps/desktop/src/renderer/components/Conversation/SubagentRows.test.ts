import { ThreadId } from '@consola/conversation';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '../../../shared/workspace';
import type { SessionSubagents } from '../../hooks/useHeldSubagents';
import SubagentRows from './SubagentRows';

// The avatar and the clock are conversation-ui's, with tests of their own.
vi.mock('@consola/conversation-ui', async (load) => ({
  ...(await load<typeof import('@consola/conversation-ui')>()),
  SubagentAvatar: () => null,
  SubagentElapsed: () => '1m 05s',
}));

const rows: Array<{ onActivate?: (event: { detail: number }) => void }> = [];
vi.mock('../InfoPanel/InfoRow', async (load) => {
  const { InfoRow } = await load<typeof import('../InfoPanel/InfoRow')>();
  return {
    InfoRow: (props: Parameters<typeof InfoRow>[0]) => {
      rows.push(props as (typeof rows)[number]);
      return InfoRow(props);
    },
  };
});

const session = { id: 's-1', name: 'Fix the flaky test' } as Session;

const row = (title: string, fields: Record<string, unknown> = {}) =>
  ({
    id: `node-${title}`,
    childThreadId: ThreadId.make(title),
    driver: 'claudeAgent',
    providerInstanceId: 'claude',
    status: 'completed',
    startedAt: { epochMilliseconds: 0 },
    completedAt: { epochMilliseconds: 65_000 },
    result: null,
    title,
    progress: null,
    ...fields,
  }) as unknown as SessionSubagents['list'][number];

const nothing = () => {};
const actions = { open: nothing, back: nothing } as unknown as SessionSubagents['actions'];

const draw = (subagents: Partial<SessionSubagents>) =>
  renderToStaticMarkup(
    createElement(SubagentRows, {
      session,
      subagents: {
        offered: true,
        path: [],
        list: [],
        running: 0,
        conversation: 'working',
        returnTo: null,
        takesKeyboard: false,
        actions,
        ...subagents,
      },
    }),
  );

/** What a press on each row does: `InfoRow` is stood in for, to press it with a click of a count. */
const rowPresses = (subagents: Partial<SessionSubagents>, acts: Partial<typeof actions>) => {
  rows.length = 0;
  draw({ ...subagents, actions: { ...actions, ...acts } });
  return rows.map((each) => (detail: number) => each.onActivate?.({ detail }));
};

describe('a double-click in the info panel', () => {
  it('opens a subagent, and does not go back by the parent that took its place', () => {
    const back = vi.fn();
    const open = vi.fn();
    const path = [{ threadId: ThreadId.make('a'), title: 'Find timers', record: null }];
    const [parent, own] = rowPresses({ path, list: [row('Read the worker')] }, { back, open });
    parent?.(2);
    own?.(2);
    expect(back).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    // A first press, and the keyboard's, which counts none.
    parent?.(1);
    parent?.(0);
    expect(back).toHaveBeenCalledTimes(2);
    own?.(1);
    own?.(0);
    expect(open).toHaveBeenCalledTimes(2);
  });
});

describe("the info panel's subagents", () => {
  it('are rows that open, with their state in words', () => {
    const drawn = draw({ list: [row('Find timers')] });
    expect(drawn).toMatch(/<button[^>]*aria-label="Open Find timers"/);
    expect(drawn).toContain('aria-description="Done"');
    expect(drawn).toContain('1m 05s');
  });

  it('say how one ended where its time would not', () => {
    expect(draw({ list: [row('Find timers', { status: 'failed' })] })).toContain('>Failed<');
    expect(draw({ list: [row('Find timers', { status: 'interrupted' })] })).toContain('>Stopped<');
  });

  it('are plain facts where nothing can be opened', () => {
    for (const drawn of [
      draw({ offered: false, list: [row('Find timers')] }),
      draw({ list: [row('Find timers', { childThreadId: null })] }),
    ]) {
      expect(drawn).not.toContain('<button');
      expect(drawn).toContain('>Done<');
    }
  });

  it('are cut to a glance, with the rest one press away', () => {
    const list = Array.from({ length: 14 }, (_, index) => row(`Agent ${index}`));
    const drawn = draw({ list });
    expect(drawn.match(/class="info-row"/g)).toHaveLength(6);
    expect(drawn).toContain('Show all 14');
  });

  it('come after the parent inside one, which is the way back', () => {
    const drawn = draw({
      path: [{ threadId: ThreadId.make('a'), title: 'Find timers', record: null }],
      list: [row('Read the worker')],
    });
    expect(drawn).toMatch(/<button[^>]*aria-label="Back to Fix the flaky test"/);
    expect(drawn).toContain('>Working<');
    expect(drawn.indexOf('Back to')).toBeLessThan(drawn.indexOf('Open Read the worker'));
  });

  it('name the subagent above as the parent of a nested one', () => {
    const drawn = draw({
      path: [
        {
          threadId: ThreadId.make('a'),
          title: 'Find timers',
          record: { status: 'completed' } as SessionSubagents['path'][number]['record'],
        },
        { threadId: ThreadId.make('b'), title: 'Read the worker', record: null },
      ],
    });
    expect(drawn).toContain('aria-label="Back to Find timers"');
    expect(drawn).toContain('>Done<');
  });
});
