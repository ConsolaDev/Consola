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
vi.mock('../../stores/attentionStore', () => ({ useSessionAttention: () => 'working' }));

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
        returnTo: null,
        takesKeyboard: false,
        actions,
        ...subagents,
      },
    }),
  );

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
