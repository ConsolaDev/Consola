// When an idle Claude thread compacts (t3's `IdleCompaction.ts`), and the service that sends its
// `/compact` (t3's `IdleCompactionService.ts`), over a real projection store.
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from '@consola/conversation';
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
} from '@consola/conversation';
import { describe, it } from '@effect/vitest';
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Queue from 'effect/Queue';
import * as Stream from 'effect/Stream';
import { TestClock } from 'effect/testing';
import { expect } from 'vite-plus/test';

import * as SqlitePersistence from '../persistence/Sqlite.ts';
import * as ServerSettings from '../serverSettings.ts';
import { idleCompactionWindow } from './IdleCompaction.ts';
import type { IdleCompactionRecords } from './IdleCompaction.ts';
import * as IdleCompactionService from './IdleCompactionService.ts';
import * as Orchestrator from './Orchestrator.ts';
import * as ProjectionStore from './ProjectionStore.ts';

const MINUTE = 60_000;
const at = (minutes: number) => DateTime.makeUnsafe(minutes * MINUTE);
const claude = ProviderDriverKind.make('claudeAgent');
const work = ProviderInstanceId.make('claude_work');
const personal = ProviderInstanceId.make('claude_personal');

/**
 * A listed thread on a Claude instance whose run `ordinal` completed at `completedAt` minutes on
 * 250K tokens, its prompt cache expiring an hour later.
 */
const idleThread = (input: {
  readonly name: string;
  readonly instanceId?: ProviderInstanceId;
  readonly ordinal?: number;
  readonly completedAt?: number;
}): IdleCompactionRecords => {
  const { name, instanceId = work, ordinal = 1, completedAt = 0 } = input;
  const threadId = ThreadId.make(`thread:${name}`);
  const providerThreadId = ProviderThreadId.make(`provider-thread:${name}`);
  const runId = RunId.make(`run:${name}:${ordinal}`);
  const messageId = MessageId.make(`message:${name}:${ordinal}`);
  const modelSelection = { instanceId, model: 'claude-opus-5-5' };
  const done = at(completedAt);
  return {
    thread: {
      createdBy: 'user',
      creationSource: 'web',
      id: threadId,
      projectId: ProjectId.make('project:catalog-portal'),
      title: 'Fix the sprocket',
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: 'full-access',
      interactionMode: 'default',
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: at(0),
      updatedAt: done,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: null,
        activeAttemptId: null,
        status: 'completed',
        requestedAt: done,
        startedAt: done,
        completedAt: done,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        createdBy: 'user',
        creationSource: 'web',
        id: messageId,
        threadId,
        runId,
        nodeId: null,
        role: 'user',
        text: 'Fix the sprocket in catalog-portal',
        attachments: [],
        streaming: false,
        createdAt: done,
        updatedAt: done,
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: claude,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: 'idle',
        firstRunOrdinal: 1,
        lastRunOrdinal: ordinal,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        contextUsage: null,
        nativeMetadata: null,
        goal: null,
        createdAt: at(0),
        updatedAt: done,
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make(`provider-turn:${name}:${ordinal}`),
        providerThreadId,
        nodeId: NodeId.make(`node:${name}:${ordinal}`),
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal,
        status: 'completed',
        startedAt: done,
        completedAt: done,
        tokenUsage: {
          usedTokens: 250_000,
          promptCacheTtlMs: 60 * MINUTE,
          promptCacheExpiresAt: DateTime.formatIso(at(completedAt + 60)),
          updatedAt: DateTime.formatIso(done),
        },
      },
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
};

describe('idleCompactionWindow', () => {
  const idle = idleThread({ name: 'idle' });
  const [run] = idle.runs;
  const [message] = idle.messages;
  const [providerThread] = idle.providerThreads;
  const [turn] = idle.providerTurns;

  it('opens two minutes before the cache of the last request expires', () => {
    expect(idleCompactionWindow(idle, 5 * MINUTE)).toEqual({
      runId: run!.id,
      startMs: 58 * MINUTE,
      endMs: 60 * MINUTE,
    });
  });

  it.each<{ readonly name: string; readonly records: IdleCompactionRecords; nowMs?: number }>([
    {
      name: 'under 200K tokens',
      records: {
        ...idle,
        providerTurns: [{ ...turn!, tokenUsage: { ...turn!.tokenUsage!, usedTokens: 199_999 } }],
      },
    },
    { name: 'once the cache has expired', records: idle, nowMs: 60 * MINUTE },
    {
      name: 'when the last message was /compact',
      records: { ...idle, messages: [{ ...message!, text: ' /compact ' }] },
    },
    {
      name: 'while a runtime request is pending',
      records: {
        ...idle,
        runtimeRequests: [
          {
            id: RuntimeRequestId.make('request:idle'),
            nodeId: NodeId.make('node:idle:1'),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: 'user_input',
            status: 'pending',
            responseCapability: { type: 'message' },
            createdAt: at(0),
            resolvedAt: null,
          },
        ],
      },
    },
    {
      name: 'on a Codex thread',
      records: {
        ...idle,
        providerThreads: [{ ...providerThread!, driver: ProviderDriverKind.make('codex') }],
      },
    },
    {
      name: 'on a subagent, which no thread list shows',
      records: {
        ...idle,
        thread: {
          ...idle.thread,
          lineage: {
            parentThreadId: ThreadId.make('thread:parent'),
            relationshipToParent: 'subagent',
            rootThreadId: ThreadId.make('thread:parent'),
          },
        },
      },
    },
    {
      name: 'on a settled thread',
      records: { ...idle, thread: { ...idle.thread, settledAt: at(1) } },
    },
    {
      name: 'on a snoozed thread',
      records: { ...idle, thread: { ...idle.thread, snoozedUntil: at(90) } },
    },
  ])('stays shut $name', ({ records, nowMs = 5 * MINUTE }) => {
    expect(idleCompactionWindow(records, nowMs)).toBeNull();
  });
});

const threadEvents = ({ thread, providerThreads }: IdleCompactionRecords) => [
  {
    id: EventId.make(`event:${thread.id}:created`),
    type: 'thread.created' as const,
    threadId: thread.id,
    occurredAt: thread.createdAt,
    payload: thread,
  },
  ...providerThreads.map((payload) => ({
    id: EventId.make(`event:${payload.id}:updated`),
    type: 'provider-thread.updated' as const,
    threadId: thread.id,
    occurredAt: payload.updatedAt,
    payload,
  })),
];

const runEvents = ({ thread, runs, messages, providerTurns }: IdleCompactionRecords) => [
  ...messages.map((payload) => ({
    id: EventId.make(`event:${payload.id}:updated`),
    type: 'message.updated' as const,
    threadId: thread.id,
    occurredAt: payload.updatedAt,
    payload,
  })),
  ...runs.map((payload) => ({
    id: EventId.make(`event:${payload.id}:created`),
    type: 'run.created' as const,
    threadId: thread.id,
    runId: payload.id,
    providerInstanceId: payload.providerInstanceId,
    occurredAt: payload.requestedAt,
    payload,
  })),
  ...providerTurns.map((payload) => ({
    id: EventId.make(`event:${payload.id}:updated`),
    type: 'provider-turn.updated' as const,
    threadId: thread.id,
    nodeId: payload.nodeId,
    driver: claude,
    occurredAt: at(0),
    payload,
  })),
];

/**
 * The service over a real projection store, with an orchestrator that streams the events the test
 * sends and records each dispatch with the time it arrived.
 */
const withService = <A, E, R>(
  settings: Parameters<typeof ServerSettings.layerTest>[0],
  test: (io: {
    readonly record: (
      events: readonly OrchestrationV2DomainEvent[],
    ) => Effect.Effect<void, ProjectionStore.ProjectionStoreV2Error>;
    readonly complete: (run: OrchestrationV2Run) => Effect.Effect<void>;
    readonly dispatched: ReadonlyArray<{
      readonly atMinute: number;
      readonly command: OrchestrationV2ServerCommand;
    }>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const dispatched: Array<{ atMinute: number; command: OrchestrationV2ServerCommand }> = [];
    const layer = IdleCompactionService.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          ProjectionStore.layer.pipe(
            Layer.provide(NodeCrypto.layerDigest),
            Layer.provide(SqlitePersistence.layerMemory),
          ),
          ServerSettings.layerTest(settings),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
            dispatch: (command) =>
              Effect.gen(function* () {
                const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
                dispatched.push({ atMinute: nowMs / MINUTE, command });
                return { sequence: dispatched.length, storedEvents: [] };
              }),
          }),
        ),
      ),
    );
    return yield* Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const service = yield* IdleCompactionService.IdleCompactionService;
      yield* service.start();
      return yield* test({
        record: (recorded) => Effect.forEach(recorded, store.apply, { discard: true }),
        complete: (run) =>
          Queue.offer(events, {
            id: EventId.make(`event:${run.id}:completed`),
            type: 'run.updated',
            threadId: run.threadId,
            runId: run.id,
            occurredAt: run.completedAt ?? run.requestedAt,
            payload: run,
          }).pipe(Effect.asVoid),
        dispatched,
      });
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

// A minute at a time, so the service's fibers run between steps as they would between real minutes.
const elapse = Effect.fnUntraced(function* (minutes: number) {
  for (let minute = 0; minute < minutes; minute += 1) yield* TestClock.adjust('1 minute');
});

const idleCompaction = (records: IdleCompactionRecords) => {
  const runId = records.runs[0]!.id;
  return {
    type: 'message.dispatch',
    commandId: `server:idle-compact:${records.thread.id}:${runId}`,
    messageId: `idle-compact:${records.thread.id}:${runId}`,
    threadId: records.thread.id,
    text: '/compact',
    attachments: [],
    createdBy: 'agent',
    creationSource: 'server',
    idleCompaction: 'beforeCacheExpires',
    dispatchMode: { type: 'start_immediately' },
  };
};

describe('IdleCompactionService', () => {
  it.effect(
    'sends /compact two minutes before the cache expires, on an instance set to compact then',
    () =>
      withService(
        {
          idleCompaction: 'beforeCacheExpires',
          providerInstances: {
            [work]: { driver: claude, config: {} },
            [personal]: { driver: claude, config: { idleCompaction: 'onReturn' } },
          },
        },
        ({ record, complete, dispatched }) =>
          Effect.gen(function* () {
            const compacting = idleThread({ name: 'work', instanceId: work });
            const onReturn = idleThread({ name: 'personal', instanceId: personal });
            for (const records of [compacting, onReturn]) {
              yield* record([...threadEvents(records), ...runEvents(records)]);
              yield* complete(records.runs[0]!);
            }
            yield* elapse(120);
            expect(dispatched).toEqual([{ atMinute: 58, command: idleCompaction(compacting) }]);
          }),
      ),
  );

  it.effect('a run that completes later moves the compaction to its own cache', () =>
    withService(
      { idleCompaction: 'beforeCacheExpires', providerInstances: { [work]: { driver: claude } } },
      ({ record, complete, dispatched }) =>
        Effect.gen(function* () {
          const first = idleThread({ name: 'work' });
          yield* record([...threadEvents(first), ...runEvents(first)]);
          yield* complete(first.runs[0]!);
          yield* elapse(30);
          const second = idleThread({ name: 'work', ordinal: 2, completedAt: 30 });
          yield* record(runEvents(second));
          yield* complete(second.runs[0]!);
          yield* elapse(120);
          expect(dispatched).toEqual([{ atMinute: 88, command: idleCompaction(second) }]);
        }),
    ),
  );
});
