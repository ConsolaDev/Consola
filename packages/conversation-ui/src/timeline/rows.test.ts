import { NodeId, ProviderDriverKind, ProviderTurnId, RunId } from '@consola/conversation';
import { workspacePreparationTurnItemId } from '@consola/conversation/worktrees';
import { describe, expect, it } from 'vite-plus/test';

import type { ItemOf } from '../items/messages.tsx';
import {
  assistantMessage,
  FIXTURE_AT,
  FIXTURE_THREAD,
  itemBase,
  ITEM_FIXTURES,
  projectionOf,
  userMessage,
} from '../testing/items.ts';
import { groupTimelineRows, timelineRows } from './rows.ts';

function mcpSignInNotice(
  id: string,
  ordinal: number,
  server: string,
  runId?: RunId,
): ItemOf<'system_notice'> {
  return {
    ...itemBase(id, ordinal),
    ...(runId === undefined ? {} : { runId }),
    type: 'system_notice',
    title: `MCP server ${server} needs a sign-in`,
    message: `The ${server} MCP server needs a sign-in before Claude can use it.`,
    mcpSignIn: { server },
  };
}

describe('timelineRows', () => {
  it('draws nothing before the thread is loaded', () => {
    expect(timelineRows(null)).toEqual([]);
  });

  it("keeps every visible item in the host's order, one row each, every kind included", () => {
    const items = Object.values(ITEM_FIXTURES);
    const rows = timelineRows(projectionOf(items));
    expect(rows.map((row) => row.item.type)).toEqual(items.map((item) => item.type));
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it('leaves out a message still waiting in the queue, until its turn starts', () => {
    const queued = {
      ...userMessage('queued', 1, 'Next, run the benchmark.'),
      inputIntent: 'queued_turn' as const,
      status: 'pending' as const,
    };
    const rows = timelineRows(projectionOf([userMessage('first', 0, 'Fix it.'), queued]));
    expect(rows.map((row) => row.item.id)).toEqual(['first']);
  });

  it('leaves out the items of a rolled-back run', () => {
    const rolledBack = RunId.make('run-rolled-back');
    const projection = projectionOf([
      userMessage('kept', 0, 'Fix it.'),
      { ...assistantMessage('undone', 1, 'Done.'), runId: rolledBack },
    ]);
    const rows = timelineRows({
      ...projection,
      runs: [
        {
          ...({} as (typeof projection.runs)[number]),
          id: rolledBack,
          threadId: FIXTURE_THREAD,
          status: 'rolled_back',
          startedAt: FIXTURE_AT,
        },
      ],
    });
    expect(rows.map((row) => row.item.id)).toEqual(['kept']);
  });

  it('draws an item the host lists twice once', () => {
    const message = userMessage('twice', 0, 'Fix it.');
    expect(timelineRows(projectionOf([message, message]))).toHaveLength(1);
  });

  it("leaves out a worktree's preparation while the setup card says it, until its run starts", () => {
    const preparing = RunId.make('run-preparing');
    const prompt = { ...userMessage('prompt', 0, 'Fix it.'), runId: preparing };
    const preparation: ItemOf<'command_execution'> = {
      ...itemBase('preparation', 1, 'running'),
      id: workspacePreparationTurnItemId(preparing),
      runId: preparing,
      type: 'command_execution',
      title: 'Preparing worktree',
      input: 'Preparing workspace',
    };
    const base = projectionOf([prompt, preparation]);
    const runWith = (startedAt: typeof FIXTURE_AT | null, status: 'preparing' | 'running') => ({
      ...base,
      runs: [
        {
          ...({} as (typeof base.runs)[number]),
          id: preparing,
          threadId: FIXTURE_THREAD,
          status,
          startedAt,
        },
      ],
    });
    const ids = (projection: typeof base, hideWorktreeSetup?: boolean) =>
      timelineRows(projection, { hideWorktreeSetup }).map((row) => row.item.id);
    expect(ids(runWith(null, 'preparing'))).toEqual(['prompt', preparation.id]);
    expect(ids(runWith(null, 'preparing'), true)).toEqual(['prompt']);
    // Once its run started, the card is gone and the preparation is the run's first line.
    expect(ids(runWith(FIXTURE_AT, 'running'), true)).toEqual(['prompt', preparation.id]);
    // A command of the agent's is never left out, in the preparation's very words too.
    const command = {
      ...ITEM_FIXTURES.command_execution,
      runId: preparing,
      input: 'Preparing workspace',
    };
    const withCommand = {
      ...projectionOf([prompt, command]),
      runs: runWith(null, 'preparing').runs,
    };
    expect(ids(withCommand, true)).toEqual(['prompt', command.id]);
  });

  it('leaves out the active usage-limit rows when the composer strip shows the same stop', () => {
    const limitedRun = RunId.make('run-limited');
    const rootNodeId = NodeId.make('node-root');
    const providerTurnId = ProviderTurnId.make('provider-turn-1');
    const prompt = {
      ...userMessage('prompt', 0, 'Fix it.'),
      runId: limitedRun,
      nodeId: rootNodeId,
    };
    const syntheticNotice = {
      ...assistantMessage(
        'claude-limit-msg',
        1,
        "You've hit your 5-hour limit · resets 3:20pm (Europe/Stockholm)",
      ),
      runId: limitedRun,
      nodeId: rootNodeId,
      providerTurnId,
    };
    const claudePauseNotice: ItemOf<'system_notice'> = {
      ...itemBase('claude-pause', 2),
      runId: limitedRun,
      nodeId: rootNodeId,
      providerTurnId,
      nativeItemRef: {
        driver: ProviderDriverKind.make('claudeAgent'),
        nativeId: `usage-limit:${providerTurnId}:1`,
        strength: 'weak',
      },
      type: 'system_notice',
      message: 'Claude paused for a usage limit.',
    };
    const limitError: ItemOf<'error'> = {
      ...itemBase('limit-error', 3, 'failed'),
      runId: limitedRun,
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
    };
    const base = projectionOf([prompt, syntheticNotice, claudePauseNotice, limitError]);
    const projection = {
      ...base,
      runs: [
        {
          ...({} as (typeof base.runs)[number]),
          id: limitedRun,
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

    expect(timelineRows(projection).map((row) => row.item.id)).toEqual([
      'prompt',
      'claude-limit-msg',
      'claude-pause',
      'limit-error',
    ]);
    expect(
      timelineRows(projection, { hideUsageLimitNotice: true }).map((row) => row.item.id),
    ).toEqual(['prompt']);
  });
});

describe('groupTimelineRows', () => {
  it('keeps a single MCP sign-in notice as an ordinary row', () => {
    const rows = timelineRows(
      projectionOf([userMessage('u1', 0, 'Hi'), mcpSignInNotice('s1', 1, 'notion')]),
    );
    const entries = groupTimelineRows(rows);
    expect(entries.map((entry) => entry.kind)).toEqual(['item', 'item']);
  });

  it('collapses two or more adjacent MCP sign-in notices from the same run into one group', () => {
    const rows = timelineRows(
      projectionOf([
        userMessage('u1', 0, 'Hi'),
        mcpSignInNotice('s1', 1, 'notion'),
        mcpSignInNotice('s2', 2, 'miro'),
        assistantMessage('a1', 3, 'Done.'),
      ]),
    );
    const entries = groupTimelineRows(rows);
    expect(entries.map((entry) => entry.kind)).toEqual(['item', 'mcp_sign_in_group', 'item']);
    const group = entries[1];
    expect(group?.kind).toBe('mcp_sign_in_group');
    if (group?.kind === 'mcp_sign_in_group') {
      expect(group.items.map((item) => item.mcpSignIn.server)).toEqual(['notion', 'miro']);
    }
  });

  it('keeps MCP sign-in notices from different runs separate', () => {
    const run1 = RunId.make('run-1');
    const run2 = RunId.make('run-2');
    const rows = timelineRows(
      projectionOf([
        mcpSignInNotice('s1', 0, 'notion', run1),
        mcpSignInNotice('s2', 1, 'miro', run2),
      ]),
    );
    expect(groupTimelineRows(rows).map((entry) => entry.kind)).toEqual(['item', 'item']);
  });
});
