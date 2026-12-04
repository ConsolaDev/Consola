import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vitest';
import type { ConversationFacts } from '../followerContract';
import {
  conversationFacts,
  readConversation,
  sameFacts,
  WAKE_GRACE_MS,
  withSideChats,
} from './conversationFollower';

/**
 * The facts main reads of a thread (42.38, CON-206), from projections cut down to the fields the
 * reader looks at. The replayed conversations in `../conversationFollower.test.ts` read the
 * same facts off whole threads; these hold the edges a replay does not reach.
 */

const AT = DateTime.makeUnsafe('2026-11-29T10:00:00.000Z');
const LATER = DateTime.makeUnsafe('2026-11-29T10:05:00.000Z');

type Run = { id: string; ordinal: number; status: string; userMessageId: string };
type Overrides = {
  runs?: Run[];
  items?: Array<Record<string, unknown>>;
  requests?: Array<Record<string, unknown>>;
  messages?: Array<Record<string, unknown>>;
  thread?: Record<string, unknown>;
  providerThreads?: Array<Record<string, unknown>>;
};

const run = (id: string, ordinal: number, status: string): Run => ({
  id,
  ordinal,
  status,
  userMessageId: `message-${ordinal}`,
});

function projection(overrides: Overrides = {}): OrchestrationV2ThreadProjection {
  const items = overrides.items ?? [];
  return {
    thread: {
      title: 'Seed',
      providerInstanceId: 'harness-sprocket',
      ...overrides.thread,
    },
    runs: (overrides.runs ?? []).map((entry) => ({
      ...entry,
      requestedAt: AT,
      startedAt: AT,
      completedAt: entry.status === 'running' ? null : LATER,
    })),
    attempts: [],
    providerSessions: [],
    providerThreads: overrides.providerThreads ?? [],
    runtimeRequests: overrides.requests ?? [],
    messages: overrides.messages ?? [],
    turnItems: items,
    visibleTurnItems: items.map((item) => ({ item })),
    updatedAt: LATER,
  } as unknown as OrchestrationV2ThreadProjection;
}

const approval = (requestId: string, status = 'pending') => ({
  type: 'approval_request',
  status,
  requestId,
  runId: 'run-1',
  nodeId: null,
  startedAt: LATER,
  updatedAt: LATER,
});
const request = (id: string, status: string, capability = 'live') => ({
  id,
  status,
  createdAt: AT,
  resolvedAt: status === 'resolved' ? LATER : null,
  responseCapability:
    capability === 'not_resumable' ? { type: capability, reason: 'gone' } : { type: capability },
});
const message = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  role: 'user',
  text: `text of ${id}`,
  createdBy: 'user',
  creationSource: 'web',
  createdAt: AT,
  ...overrides,
});

describe('conversationFacts', () => {
  it('reads a thread with no turn as ready, with nothing to name', () => {
    expect(conversationFacts(projection())).toEqual({
      status: 'ready',
      askedAt: null,
      limitStop: null,
      failure: null,
      firstMessage: null,
      generatedTitle: null,
      lastPersonActAt: null,
      hasRuns: false,
      worktreePath: null,
      branch: null,
    });
  });

  it('reads the folder the thread works in: its worktree and branch, or none', () => {
    expect(
      conversationFacts(
        projection({
          thread: {
            worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
            branch: 'consola/fix-search',
          },
        }),
      ),
    ).toMatchObject({
      worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
      branch: 'consola/fix-search',
    });
    expect(
      conversationFacts(projection({ thread: { worktreePath: null, branch: 'main' } })),
    ).toMatchObject({ worktreePath: null, branch: 'main' });
  });

  it('reads a turn under way as working, and one waiting on the person as needs-attention', () => {
    const running = { runs: [run('run-1', 1, 'running')] };
    expect(conversationFacts(projection(running))).toMatchObject({
      status: 'working',
      askedAt: null,
    });
    // Asked when its request was made.
    expect(
      conversationFacts(
        projection({
          ...running,
          items: [approval('req-1')],
          requests: [request('req-1', 'pending')],
        }),
      ),
    ).toMatchObject({ status: 'needs-attention', askedAt: DateTime.toEpochMillis(AT) });
    // A request the projection does not list yet is the provider's live one, asked as its item.
    expect(conversationFacts(projection({ ...running, items: [approval('req-2')] }))).toMatchObject(
      { status: 'needs-attention', askedAt: DateTime.toEpochMillis(LATER) },
    );
  });

  it('reads a run that ended while a background subagent works as working, until it is done', () => {
    const ended = { runs: [run('run-1', 1, 'completed')] };
    const withTasks = (tasks: Array<Record<string, unknown>>) =>
      conversationFacts(
        projection({
          ...ended,
          providerThreads: [
            {
              id: 'provider-thread-1',
              providerInstanceId: 'harness-sprocket',
              pendingBackgroundTasks: tasks,
            },
          ],
        }),
      ).status;
    expect(withTasks([{ taskId: 'agent-1', kind: 'subagent' }])).toBe('working');
    // A command the agent does not await (a dev server, say) holds nothing.
    expect(withTasks([{ taskId: 'dev-server', kind: 'command' }])).toBe('ready');
    expect(withTasks([])).toBe('ready');
  });

  it('holds a run whose subagent finished after it for the agent’s wake turn, for a while', () => {
    const ended = DateTime.toEpochMillis(LATER);
    const subagent = (finishedAt: number) => ({
      type: 'subagent',
      status: 'completed',
      runId: 'run-1',
      nodeId: null,
      completedAt: DateTime.makeUnsafe(finishedAt),
    });
    const outlived = projection({
      runs: [run('run-1', 1, 'completed')],
      items: [subagent(ended + 10_000)],
    });
    // Its result came after the run ended: the agent takes a turn on it.
    expect(readConversation(outlived, ended + 20_000)).toEqual(
      expect.objectContaining({ readAgainAt: ended + 10_000 + WAKE_GRACE_MS }),
    );
    expect(conversationFacts(outlived, ended + 20_000).status).toBe('working');
    // A wake turn that never came holds no longer than the grace.
    expect(conversationFacts(outlived, ended + 10_000 + WAKE_GRACE_MS).status).toBe('ready');
    // Once the wake turn has run, the latest run is that one: nothing is owed.
    const woken = projection({
      runs: [run('run-1', 1, 'completed'), run('run-2', 2, 'completed')],
      items: [subagent(ended + 10_000)],
    });
    expect(conversationFacts(woken, ended + 20_000).status).toBe('ready');
    // A subagent the run waited for, within the turn, owes nothing either.
    const awaited = projection({
      runs: [run('run-1', 1, 'completed')],
      items: [subagent(ended - 1000)],
    });
    expect(readConversation(awaited, ended + 1000)).toEqual(
      expect.objectContaining({ readAgainAt: null }),
    );
    expect(conversationFacts(awaited, ended + 1000).status).toBe('ready');
  });

  it('waits on nobody for a request answered, or one the provider can no longer take', () => {
    const running = { runs: [run('run-1', 1, 'running')] };
    for (const requests of [
      [request('req-1', 'resolved')],
      [request('req-1', 'pending', 'not_resumable')],
    ]) {
      expect(
        conversationFacts(projection({ ...running, items: [approval('req-1')], requests })).status,
      ).toBe('working');
    }
    const answered = {
      type: 'user_input_request',
      status: 'pending',
      requestId: 'req-3',
      runId: 'run-1',
      nodeId: null,
      questionAnswer: { answers: {} },
    };
    expect(conversationFacts(projection({ ...running, items: [answered] })).status).toBe('working');
  });

  it('takes the first message from the first run, and the title only once generated', () => {
    const messages = [message('message-2'), message('message-1')];
    const runs = [run('run-2', 2, 'completed'), run('run-1', 1, 'completed')];
    const seeded = conversationFacts(
      projection({
        runs,
        messages,
        thread: { titleRegeneration: { requestId: 'c', startedAt: AT } },
      }),
    );
    expect(seeded).toMatchObject({ firstMessage: 'text of message-1', generatedTitle: null });
    expect(
      conversationFacts(
        projection({ runs, messages, thread: { title: 'Made', titleRenamed: false } }),
      ).generatedTitle,
    ).toBe('Made');
    expect(
      conversationFacts(
        projection({ runs, messages, thread: { title: 'Ours', titleRenamed: true } }),
      ).generatedTitle,
    ).toBeNull();
  });

  it('dates the person’s latest message or answer, never an app’s, an agent’s or a notification', () => {
    const LATEST = DateTime.makeUnsafe('2026-11-29T10:09:00.000Z');
    const others = [
      message('b', { context: { app: { name: 'board' } }, createdAt: LATEST }),
      message('c', { createdBy: 'agent', createdAt: LATEST }),
      message('d', { creationSource: 'server', createdAt: LATEST }),
      message('e', { notification: { kind: 'command' }, createdAt: LATEST }),
      message('f', { role: 'assistant', createdAt: LATEST }),
    ];
    // The person's message, at AT, is their latest act until they answer a request, at LATER.
    expect(
      conversationFacts(projection({ messages: [message('a'), ...others] })).lastPersonActAt,
    ).toBe(DateTime.toEpochMillis(AT));
    expect(
      conversationFacts(
        projection({
          messages: [message('a'), ...others],
          requests: [request('req-1', 'resolved'), request('req-2', 'cancelled')],
        }),
      ).lastPersonActAt,
    ).toBe(DateTime.toEpochMillis(LATER));
    expect(conversationFacts(projection({ messages: others })).lastPersonActAt).toBeNull();
  });

  it('reads a failed turn as a failure with its end, and tells equal readings apart', () => {
    const failed = conversationFacts(projection({ runs: [run('run-1', 1, 'failed')] }));
    expect(failed.failure).toEqual({ runId: 'run-1', at: DateTime.toEpochMillis(LATER) });
    expect(failed.limitStop).toBeNull();
    expect(sameFacts(failed, { ...failed })).toBe(true);
    expect(sameFacts(failed, { ...failed, failure: null })).toBe(false);
    // A move to a worktree, or a renamed branch, is news too.
    expect(sameFacts(failed, { ...failed, worktreePath: '/wt/catalog-portal-1a2b3c4d' })).toBe(
      false,
    );
    expect(sameFacts(failed, { ...failed, branch: 'consola/fix-search' })).toBe(false);
  });
});

describe("a session's side chats (CON-262)", () => {
  const facts = (changes: Partial<ConversationFacts> = {}): ConversationFacts => ({
    status: 'ready',
    askedAt: null,
    limitStop: null,
    failure: null,
    firstMessage: 'Fix the flaky search test',
    generatedTitle: 'Flaky search test',
    lastPersonActAt: 1000,
    hasRuns: true,
    worktreePath: null,
    branch: 'main',
    ...changes,
  });

  it('are the session’s alone where it has none', () => {
    const session = facts();
    expect(withSideChats(session, [])).toBe(session);
  });

  it('need the person while one asks, since its newest question, and work while one runs', () => {
    expect(
      withSideChats(facts(), [
        facts({ status: 'working' }),
        facts({ status: 'needs-attention', askedAt: 2000 }),
      ]),
    ).toMatchObject({ status: 'needs-attention', askedAt: 2000 });
    expect(
      withSideChats(facts({ status: 'needs-attention', askedAt: 3000 }), [
        facts({ status: 'needs-attention', askedAt: 2000 }),
      ]),
    ).toMatchObject({ status: 'needs-attention', askedAt: 3000 });
    expect(withSideChats(facts(), [facts({ status: 'working' })])).toMatchObject({
      status: 'working',
      askedAt: null,
    });
  });

  it('count the person’s act in one, and leave the rest the session thread’s own', () => {
    const combined = withSideChats(facts({ lastPersonActAt: 1000 }), [
      facts({
        lastPersonActAt: 5000,
        firstMessage: 'Which file holds the parser?',
        generatedTitle: 'Parser question',
        limitStop: { runId: 'run-side', at: 4000 },
        worktreePath: '/wt/catalog-portal-side',
        branch: 'consola/side',
      }),
    ]);
    expect(combined).toMatchObject({
      lastPersonActAt: 5000,
      firstMessage: 'Fix the flaky search test',
      generatedTitle: 'Flaky search test',
      limitStop: null,
      // Where the session works is its thread's: a side chat never moves it.
      worktreePath: null,
      branch: 'main',
    });
  });
});
