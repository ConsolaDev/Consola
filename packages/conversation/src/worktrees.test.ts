import * as Schema from 'effect/Schema';
import { describe, expect, it } from 'vite-plus/test';

import { RunId } from './baseSchemas.ts';
import { OrchestrationV2Command } from './orchestrationV2.ts';
import {
  CONSOLA_BRANCH_PREFIX,
  ConversationWorkspaceStart,
  WORKTREE_SETUP_STAGE_ORDER,
  WORKTREES_WS_METHODS,
  WorktreeSetupActionInput,
  WorktreeSetupActionResult,
  WorktreeSetupSnapshot,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
  WorktreesRpcGroup,
  WORKSPACE_PREPARATION_SIGNAL,
  readConversationWorkspaceStart,
  workspacePreparationTurnItemId,
  worktreeSetupStageLabel,
} from './worktrees.ts';

const decodes = <S extends Schema.Top>(schema: S, value: unknown) =>
  Schema.decodeUnknownExit(schema as never)(value)._tag === 'Success';

const snapshot = {
  threadId: 'thread-sprocket',
  phase: 'running',
  startedAt: '2026-12-04T10:00:00.000Z',
  endedAt: null,
  branch: 'consola/1a2b3c4d',
  baseRef: 'main',
  worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
  setupScript: null,
  stages: [
    {
      id: 'fetch',
      status: 'done',
      startedAt: '2026-12-04T10:00:00.000Z',
      endedAt: '2026-12-04T10:00:01.000Z',
      percent: null,
      detail: null,
      tail: [],
    },
    {
      id: 'checkout',
      status: 'running',
      startedAt: '2026-12-04T10:00:01.000Z',
      endedAt: null,
      percent: 40,
      detail: 'Checking out files',
      tail: ['Updating files: 40% (400/1000)'],
    },
  ],
  error: null,
  sequence: 3,
};

describe('the worktrees methods', () => {
  it('names its two methods, and serves them as one group', () => {
    expect(WORKTREES_WS_METHODS).toEqual({
      subscribeSetup: 'worktrees.subscribeSetup',
      setupAction: 'worktrees.setupAction',
    });
    expect([...WorktreesRpcGroup.requests.keys()].sort()).toEqual([
      'worktrees.setupAction',
      'worktrees.subscribeSetup',
    ]);
  });

  it('streams a setup snapshot, or none', () => {
    expect(decodes(WorktreeSetupStreamEvent, snapshot)).toBe(true);
    expect(decodes(WorktreeSetupStreamEvent, null)).toBe(true);
    expect(decodes(WorktreeSetupSnapshot, { ...snapshot, phase: 'paused' })).toBe(false);
    const encoded = Schema.encodeSync(WorktreeSetupSnapshot)(
      Schema.decodeUnknownSync(WorktreeSetupSnapshot)(snapshot),
    );
    expect(encoded).toEqual(snapshot);
  });

  it('subscribes by the thread alone', () => {
    expect(decodes(WorktreeSetupSubscribeInput, { threadId: 'thread-sprocket' })).toBe(true);
    expect(decodes(WorktreeSetupSubscribeInput, {})).toBe(false);
  });

  it.each(['cancel', 'retry', 'current-checkout'])('takes the action %s', (action) => {
    expect(decodes(WorktreeSetupActionInput, { threadId: 'thread-sprocket', action })).toBe(true);
  });

  it('refuses an action it does not name', () => {
    expect(
      decodes(WorktreeSetupActionInput, { threadId: 'thread-sprocket', action: 'remove' }),
    ).toBe(false);
  });

  it('answers whether the action applied, and why not in words', () => {
    expect(decodes(WorktreeSetupActionResult, { applied: true })).toBe(true);
    expect(
      decodes(WorktreeSetupActionResult, {
        applied: false,
        reason: 'The worktree is ready: the agent has started.',
      }),
    ).toBe(true);
    expect(decodes(WorktreeSetupActionResult, { reason: 'no answer' })).toBe(false);
  });
});

describe('ConversationWorkspaceStart', () => {
  it('takes a new worktree from a base, fetched from origin or not', () => {
    for (const startFromOrigin of [true, false]) {
      const start = { type: 'worktree', baseRef: 'main', startFromOrigin };
      expect(Schema.decodeUnknownSync(ConversationWorkspaceStart)(start)).toEqual(start);
      expect(readConversationWorkspaceStart(start)).toEqual(start);
    }
  });

  it('takes an existing worktree by its path', () => {
    const start = {
      type: 'existing_worktree',
      worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
    };
    expect(Schema.decodeUnknownSync(ConversationWorkspaceStart)(start)).toEqual(start);
    expect(readConversationWorkspaceStart(start)).toEqual(start);
  });

  it.each([
    ['the project root', { type: 'root' }],
    ['a new worktree with no origin choice', { type: 'worktree', baseRef: 'main' }],
    ['an existing worktree with an empty path', { type: 'existing_worktree', worktreePath: ' ' }],
  ])('has no shape for %s', (_name, start) => {
    expect(decodes(ConversationWorkspaceStart, start)).toBe(false);
  });

  it.each([
    ['the project root', { type: 'root' }],
    ['the project root on a branch', { type: 'root', branch: 'consola/sprocket' }],
    [
      'tracked repositories',
      {
        type: 'worktree',
        baseRef: 'main',
        startFromOrigin: true,
        repositories: [{ path: 'catalog-portal' }],
      },
    ],
    ['a branch name', { type: 'worktree', baseRef: 'main', startFromOrigin: true, branch: 'x' }],
    [
      'an existing worktree on a branch',
      { type: 'existing_worktree', worktreePath: '/tmp/catalog-portal', branch: 'main' },
    ],
    ['a new worktree with no origin choice', { type: 'worktree', baseRef: 'main' }],
    ['a new worktree with no base', { type: 'worktree', startFromOrigin: true }],
    ['an existing worktree with an empty path', { type: 'existing_worktree', worktreePath: ' ' }],
    ['no strategy', undefined],
    ['text', 'worktree'],
  ])('is read as nothing a conversation may ask for: %s', (_name, start) => {
    expect(readConversationWorkspaceStart(start)).toBeNull();
  });

  it('is a launch strategy a first message may carry as it is', () => {
    const workspaceStrategy = Schema.decodeSync(ConversationWorkspaceStart)({
      type: 'worktree',
      baseRef: 'origin/main',
      startFromOrigin: true,
    });
    const command = {
      type: 'message.dispatch',
      commandId: 'command-sprocket',
      createdBy: 'user',
      creationSource: 'web',
      threadId: 'thread-sprocket',
      messageId: 'message-sprocket',
      text: 'Tidy the catalog.',
      attachments: [],
      dispatchMode: { type: 'defer_start', workspaceStrategy },
    };
    expect(decodes(OrchestrationV2Command, command)).toBe(true);
  });
});

describe('the setup stages and the branch prefix', () => {
  it('orders and labels every stage', () => {
    expect(WORKTREE_SETUP_STAGE_ORDER).toEqual([
      'fetch',
      'checkout',
      'submodules',
      'setup-script',
      'agent',
    ]);
    for (const stage of WORKTREE_SETUP_STAGE_ORDER) {
      expect(worktreeSetupStageLabel(stage).length).toBeGreaterThan(0);
    }
    expect(worktreeSetupStageLabel('agent')).toBe('Start agent');
  });

  it("names Consola's branches under consola/", () => {
    expect(CONSOLA_BRANCH_PREFIX).toBe('consola/');
  });
});

describe('the workspace preparation item', () => {
  it("is named in a run's signals, which no harness's item is named in", () => {
    expect(WORKSPACE_PREPARATION_SIGNAL).toBe('workspace-preparation');
    expect(workspacePreparationTurnItemId(RunId.make('run:thread-1:ordinal:1'))).toBe(
      'turn-item:run:run%3Athread-1%3Aordinal%3A1:signal:workspace-preparation',
    );
    // Every item a harness reports is named `turn-item:provider:<driver>:native-item:<id>`, its
    // parts encoded, so no run id or native id can make one read as a run's signal.
    expect(workspacePreparationTurnItemId(RunId.make('x:signal:workspace-preparation'))).toBe(
      'turn-item:run:x%3Asignal%3Aworkspace-preparation:signal:workspace-preparation',
    );
  });
});
