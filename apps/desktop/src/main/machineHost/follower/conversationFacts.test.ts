import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vitest';
import { conversationFacts, sameFacts } from './conversationFollower';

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
});
const request = (id: string, status: string, capability = 'live') => ({
  id,
  status,
  responseCapability:
    capability === 'not_resumable' ? { type: capability, reason: 'gone' } : { type: capability },
});
const message = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  role: 'user',
  text: `text of ${id}`,
  createdBy: 'user',
  creationSource: 'web',
  ...overrides,
});

describe('conversationFacts', () => {
  it('reads a thread with no turn as ready, with nothing to name', () => {
    expect(conversationFacts(projection())).toEqual({
      status: 'ready',
      limitStop: null,
      failure: null,
      firstMessage: null,
      generatedTitle: null,
      personActions: 0,
      hasRuns: false,
    });
  });

  it('reads a turn under way as working, and one waiting on the person as needs-attention', () => {
    const running = { runs: [run('run-1', 1, 'running')] };
    expect(conversationFacts(projection(running)).status).toBe('working');
    expect(
      conversationFacts(
        projection({
          ...running,
          items: [approval('req-1')],
          requests: [request('req-1', 'pending')],
        }),
      ).status,
    ).toBe('needs-attention');
    // A request the projection does not list yet is the provider's live one.
    expect(conversationFacts(projection({ ...running, items: [approval('req-2')] })).status).toBe(
      'needs-attention',
    );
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

  it('counts the person’s messages and answers, never an app’s, an agent’s or a notification', () => {
    const facts = conversationFacts(
      projection({
        messages: [
          message('a'),
          message('b', { context: { app: { name: 'board' } } }),
          message('c', { createdBy: 'agent' }),
          message('d', { creationSource: 'server' }),
          message('e', { notification: { kind: 'command' } }),
          message('f', { role: 'assistant' }),
        ],
        requests: [request('req-1', 'resolved'), request('req-2', 'cancelled')],
      }),
    );
    expect(facts.personActions).toBe(2);
  });

  it('reads a failed turn as a failure with its end, and tells equal readings apart', () => {
    const failed = conversationFacts(projection({ runs: [run('run-1', 1, 'failed')] }));
    expect(failed.failure).toEqual({ runId: 'run-1', at: DateTime.toEpochMillis(LATER) });
    expect(failed.limitStop).toBeNull();
    expect(sameFacts(failed, { ...failed })).toBe(true);
    expect(sameFacts(failed, { ...failed, failure: null })).toBe(false);
  });
});
