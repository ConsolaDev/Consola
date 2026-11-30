import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
} from '@consola/conversation';
import {
  applyConversationThreadItem,
  initialConversationThreadState,
} from '@consola/conversation-client/state/thread';
import type { ConversationThreadState } from '@consola/conversation-client/state/thread';
import { ThreadId } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vitest';
import type { ConversationFacts } from '../followerContract';
import { readConversation } from './conversationFollower';
import { retainForFacts } from './retainForFacts';

/**
 * What main's follower keeps of a thread (42.38, CON-206): a long thread, played event by event
 * through the client's reducer twice, once whole and once kept down by `retainForFacts` as the
 * follower keeps it, must read the same facts at every step, while what is kept stays bounded.
 * The thread passes through every state the facts tell apart: a turn at work, a question waiting,
 * an answer, a background subagent outliving its run, the wake turn it owes, and a usage limit.
 */

const THREAD = 'thread-sprocket';
const INSTANCE = 'harness-sprocket';
const BASE = DateTime.toEpochMillis(DateTime.makeUnsafe('2026-11-29T10:00:00.000Z'));
const at = (ms: number) => DateTime.makeUnsafe(BASE + ms);

/** The thread as it begins: no turn yet. */
const EMPTY = {
  thread: {
    id: THREAD,
    title: 'Catalog portal',
    providerInstanceId: INSTANCE,
    activeProviderThreadId: null,
  },
  runs: [],
  attempts: [],
  nodes: [],
  subagents: [],
  providerSessions: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  messages: [],
  plans: [],
  turnItems: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: [],
  updatedAt: at(0),
} as unknown as OrchestrationV2ThreadProjection;

/** A script of the thread's events, in order, each with when it happened (ms after BASE). */
function longThread(turns: number): Array<{ type: string; payload: unknown; ms: number }> {
  const events: Array<{ type: string; payload: unknown; ms: number }> = [];
  let ms = 0;
  const emit = (type: string, payload: unknown) => {
    ms += 1_000;
    events.push({ type, payload, ms });
  };
  const run = (n: number, status: string, completed = false) => ({
    id: `run-${n}`,
    threadId: THREAD,
    ordinal: n,
    providerInstanceId: INSTANCE,
    userMessageId: `message-${n}`,
    rootNodeId: `node-${n}`,
    activeAttemptId: null,
    status,
    requestedAt: at(ms),
    startedAt: at(ms),
    completedAt: completed ? at(ms + 1_000) : null,
  });
  const item = (n: number, id: string, type: string, status: string, extra = {}) => ({
    id: `${id}`,
    threadId: THREAD,
    runId: `run-${n}`,
    nodeId: `node-${n}`,
    ordinal: 0,
    type,
    status,
    startedAt: at(ms),
    completedAt: status === 'running' || status === 'pending' ? null : at(ms + 1_000),
    updatedAt: at(ms + 1_000),
    ...extra,
  });
  const request = (id: string, status: string) => ({
    id,
    nodeId: 'node',
    providerTurnId: null,
    nativeRequestRef: null,
    kind: 'command',
    status,
    responseCapability: { type: 'live', providerSessionId: 'provider-session-1' },
    createdAt: at(ms),
    resolvedAt: status === 'resolved' ? at(ms + 1_000) : null,
  });

  emit('provider-session.attached', {
    id: 'provider-session-1',
    providerInstanceId: INSTANCE,
    lastError: null,
  });
  for (let n = 1; n <= turns; n += 1) {
    emit('message.updated', {
      id: `message-${n}`,
      threadId: THREAD,
      runId: `run-${n}`,
      nodeId: null,
      role: 'user',
      text: `Turn ${n} for the catalog`,
      createdBy: 'user',
      creationSource: 'web',
      attachments: [],
      createdAt: at(ms + 1_000),
      updatedAt: at(ms + 1_000),
    });
    emit('run.updated', run(n, 'running'));
    for (let tool = 1; tool <= 12; tool += 1) {
      emit('turn-item.updated', item(n, `tool-${n}-${tool}`, 'command_execution', 'running'));
      emit('turn-item.updated', item(n, `tool-${n}-${tool}`, 'command_execution', 'completed'));
    }
    emit('turn-item.updated', item(n, `answer-${n}`, 'assistant_message', 'completed'));
    if (n % 10 === 0) {
      // A question, then the person's answer.
      emit('runtime-request.updated', request(`request-${n}`, 'pending'));
      emit(
        'turn-item.updated',
        item(n, `approval-${n}`, 'approval_request', 'pending', { requestId: `request-${n}` }),
      );
      emit('runtime-request.updated', request(`request-${n}`, 'resolved'));
      emit(
        'turn-item.updated',
        item(n, `approval-${n}`, 'approval_request', 'completed', { requestId: `request-${n}` }),
      );
    }
    if (n % 25 === 0) {
      // A background subagent outlives its run; its result owes the agent a wake turn.
      emit('turn-item.updated', item(n, `subagent-${n}`, 'subagent', 'running'));
      emit('run.updated', run(n, 'completed', true));
      emit('turn-item.updated', item(n, `subagent-${n}`, 'subagent', 'completed'));
      continue;
    }
    if (n === turns) {
      // The last turn stops on a usage limit.
      emit(
        'turn-item.updated',
        item(n, `error-${n}`, 'error', 'failed', {
          nodeId: `node-${n}`,
          failure: {
            class: 'usage_limit',
            message: 'You have hit your limit.',
            code: null,
            retryable: false,
          },
        }),
      );
      emit('run.updated', run(n, 'failed', true));
      continue;
    }
    emit('run.updated', run(n, 'completed', true));
  }
  return events;
}

/** Every row the projection holds, across every list. */
const rowsOf = (projection: OrchestrationV2ThreadProjection) =>
  Object.values(projection).reduce<number>(
    (sum, value) => sum + (Array.isArray(value) ? value.length : 0),
    0,
  );

const factsAt = (state: ConversationThreadState, now: number): ConversationFacts => {
  const projection = state.stream.projection;
  if (projection === null) throw new Error('No projection yet.');
  return readConversation(projection, now).facts;
};

describe('retainForFacts', () => {
  it('keeps a long thread small, and reads the same facts as the whole of it at every step', () => {
    const threadId = ThreadId.make(THREAD);
    const snapshot = {
      kind: 'snapshot',
      snapshotSequence: 0,
      projection: EMPTY,
    } as unknown as OrchestrationV2ThreadStreamItem;
    let whole = applyConversationThreadItem(initialConversationThreadState(threadId), snapshot);
    let kept = applyConversationThreadItem(
      initialConversationThreadState(threadId),
      snapshot,
      retainForFacts,
    );

    const seen = new Set<string>();
    let largestKept = 0;
    let sequence = 0;
    for (const { type, payload, ms } of longThread(99)) {
      sequence += 1;
      const item = {
        kind: 'event',
        sequence,
        event: { id: `event-${sequence}`, threadId: THREAD, type, payload, occurredAt: at(ms) },
      } as unknown as OrchestrationV2ThreadStreamItem;
      whole = applyConversationThreadItem(whole, item);
      kept = applyConversationThreadItem(kept, item, retainForFacts);
      const now = BASE + ms;
      const read = factsAt(whole, now);
      expect(factsAt(kept, now), `after event ${sequence} (${type})`).toEqual(read);
      seen.add(read.status);
      if (read.status === 'working' && !whole.stream.projection?.runs.some(isActive)) {
        seen.add('working on a wake turn owed');
      }
      largestKept = Math.max(largestKept, rowsOf(kept.stream.projection ?? EMPTY));
    }

    // The thread went through every state the facts tell apart.
    expect([...seen].sort()).toEqual(
      ['needs-attention', 'ready', 'working', 'working on a wake turn owed'].sort(),
    );
    const end = factsAt(whole, BASE + 10_000_000);
    expect(end.limitStop).toEqual({ runId: 'run-99', at: expect.any(Number) });
    expect(end.firstMessage).toBe('Turn 1 for the catalog');
    expect(end.lastPersonActAt).not.toBeNull();
    // Whole, the thread holds thousands of rows; what the follower keeps stays a few dozen.
    expect(rowsOf(whole.stream.projection ?? EMPTY)).toBeGreaterThan(2_500);
    expect(largestKept).toBeLessThan(40);
  });

  it('keeps a question, its request and its run, whatever run it is in', () => {
    const approval = {
      id: 'approval-old',
      runId: 'run-2',
      type: 'approval_request',
      status: 'pending',
      requestId: 'request-old',
      updatedAt: at(5),
    };
    const projection = {
      ...EMPTY,
      runs: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
        id: `run-${n}`,
        ordinal: n,
        status: n === 2 ? 'running' : 'completed',
        userMessageId: `message-${n}`,
        startedAt: at(n),
        completedAt: n === 2 ? null : at(n * 1_000),
      })),
      runtimeRequests: [
        {
          id: 'request-old',
          status: 'pending',
          responseCapability: { type: 'live' },
          createdAt: at(5),
        },
      ],
      turnItems: [approval],
      visibleTurnItems: [{ item: approval }],
    } as unknown as OrchestrationV2ThreadProjection;
    const kept = retainForFacts(projection);
    expect(kept.runs.map((run) => run.id)).toContain('run-2');
    expect(kept.runtimeRequests.map((request) => request.id)).toEqual(['request-old']);
    expect(readConversation(kept, BASE).facts).toEqual(readConversation(projection, BASE).facts);
    expect(readConversation(kept, BASE).facts.status).toBe('needs-attention');
  });
});

const isActive = (run: { readonly status: string }) =>
  ['preparing', 'starting', 'running', 'waiting'].includes(run.status);
