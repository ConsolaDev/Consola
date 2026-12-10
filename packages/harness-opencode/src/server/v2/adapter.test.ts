import { assert, describe, it } from '@effect/vitest';
import * as NodeServices from '@effect/platform-node/NodeServices';
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from '@consola/conversation';
import type {
  ModelSelection,
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
} from '@consola/conversation';
import * as IdAllocator from '@consola/harness-core/server/IdAllocator';
import * as McpProviderSessions from '@consola/harness-core/server/McpProviderSessions';
import * as ProviderAdapter from '@consola/harness-core/server/ProviderAdapter';
import * as ProviderContinuationRequests from '@consola/harness-core/server/ProviderContinuationRequests';
import * as TestProviderHost from '@consola/harness-testing/TestProviderHost';
import * as DateTime from 'effect/DateTime';
import * as Digest from 'effect/crypto/Digest';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Queue from 'effect/Queue';
import * as Stream from 'effect/Stream';
import * as TestClock from 'effect/testing/TestClock';

import * as OpenCode2Server from './OpenCode2Server.ts';
import * as OpenCode2AdapterV2 from './adapter.ts';

const INSTANCE_ID = ProviderInstanceId.make('opencode-test');
const SESSION_ID = ProviderSessionId.make('session-test-1');
const THREAD_ID = ThreadId.make('thread-test-1');
const PROJECT_ID = ProjectId.make('project-test-1');
const CWD = '/workspace/project';

const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: 'full-access',
  interactionMode: 'default',
  cwd: CWD,
});

const modelSelection: ModelSelection = {
  instanceId: INSTANCE_ID,
  model: 'openai/gpt-5.4',
};

const makeAppThread = (createdAt: DateTime.Utc): OrchestrationV2AppThread => ({
  createdBy: 'user',
  creationSource: 'web',
  id: THREAD_ID,
  projectId: PROJECT_ID,
  title: 'Test thread',
  titleRenamed: false,
  providerInstanceId: INSTANCE_ID,
  modelSelection,
  runtimeMode: 'full-access',
  interactionMode: 'default',
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: THREAD_ID,
  },
  forkedFrom: null,
  createdAt,
  updatedAt: createdAt,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const makeTurnInput = (
  providerThread: OrchestrationV2ProviderThread,
  ordinal: number,
  createdAt: DateTime.Utc,
): ProviderAdapter.ProviderAdapterV2TurnInput => ({
  threadId: THREAD_ID,
  runId: RunId.make(`run-${ordinal}`),
  attemptId: RunAttemptId.make(`attempt-${ordinal}`),
  rootNodeId: NodeId.make(`node-${ordinal}`),
  runOrdinal: ordinal,
  providerTurnOrdinal: ordinal,
  providerThread,
  appThread: makeAppThread(createdAt),
  modelSelection,
  runtimePolicy,
  message: {
    messageId: MessageId.make(`msg-${ordinal}`),
    text: `Hello ${ordinal}`,
    attachments: [],
    createdBy: 'user',
    creationSource: 'web',
  },
});

const makeFakeV2Harness = (options: {
  readonly version: string;
  readonly getCachedModels?: OpenCode2AdapterV2.OpenCode2AdapterOptions['getCachedModels'];
}) =>
  Effect.gen(function* () {
    const eventsQueue = yield* Queue.unbounded<unknown>();
    const counts = {
      modelList: 0,
      mcpAdd: 0,
      mcpRemove: 0,
      prompt: 0,
    };
    const fakeClient = {
      model: {
        list: () =>
          Effect.sync(() => {
            counts.modelList += 1;
            return { data: [] };
          }),
      },
      mcp: {
        add: () =>
          Effect.sync(() => {
            counts.mcpAdd += 1;
          }),
        remove: () =>
          Effect.sync(() => {
            counts.mcpRemove += 1;
          }),
      },
      session: {
        create: () =>
          Effect.succeed({
            id: 'ses_v2_1',
            agent: 'build',
            model: { providerID: 'openai', id: 'gpt-5.4', variant: 'default' },
            location: { directory: CWD },
            title: 'Test thread',
          }),
        permission: {
          set: () => Effect.void,
        },
        instructions: {
          entry: {
            put: () => Effect.void,
          },
        },
        steer: {
          list: () => Effect.succeed({ data: [] }),
        },
        prompt: () =>
          Effect.sync(() => {
            counts.prompt += 1;
          }),
      },
    };
    const fakeServer = OpenCode2Server.OpenCode2Server.of({
      withConnection: (use) =>
        use({
          url: 'http://127.0.0.1:4096',
          version: options.version,
          external: false,
          client: fakeClient as never,
          events: Effect.succeed(Stream.fromQueue(eventsQueue) as never),
          usageLimits: Effect.undefined,
          imageJobs: Effect.succeed(new Map()),
          readImage: () => Effect.undefined,
        } as never),
      forget: Effect.void,
      connections: Stream.empty,
    });
    const fakeContinuations = ProviderContinuationRequests.ProviderContinuationRequests.of({
      offer: () => Effect.void,
      take: Effect.never,
    });
    const testLayer = Layer.mergeAll(
      TestProviderHost.layer({ cwd: CWD }),
      IdAllocator.layer,
      McpProviderSessions.layer,
      Digest.layerWebCrypto,
      Layer.succeed(OpenCode2Server.OpenCode2Server, fakeServer),
      Layer.succeed(ProviderContinuationRequests.ProviderContinuationRequests, fakeContinuations),
    ).pipe(Layer.provideMerge(NodeServices.layer));
    const { adapter, mcpSessions } = yield* Effect.gen(function* () {
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const adapter = yield* OpenCode2AdapterV2.make(INSTANCE_ID, {
        ...(options.getCachedModels === undefined
          ? {}
          : { getCachedModels: options.getCachedModels }),
      });
      return { adapter, mcpSessions };
    }).pipe(Effect.provide(testLayer));
    const emitExecutionComplete = () =>
      Effect.gen(function* () {
        yield* Queue.offer(eventsQueue, {
          type: 'session.execution.started',
          data: { sessionID: 'ses_v2_1' },
        });
        yield* Queue.offer(eventsQueue, {
          type: 'session.execution.succeeded',
          data: { sessionID: 'ses_v2_1' },
        });
      });
    return { adapter, mcpSessions, counts, emitExecutionComplete };
  });

describe('OpenCode2AdapterV2 startup optimizations', () => {
  it.effect('reuses cached driver models in ensureThread without calling client.model.list()', () =>
    Effect.gen(function* () {
      const { adapter, counts } = yield* makeFakeV2Harness({
        version: '2.2.6',
        getCachedModels: () => [
          {
            providerID: 'openai',
            id: 'gpt-5.4',
            name: 'GPT-5.4',
            variants: [{ id: 'high' }],
            contextWindow: 200_000,
          },
        ],
      });
      const runtime = yield* adapter.openSession({
        providerSessionId: SESSION_ID,
        threadId: THREAD_ID,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection,
        runtimePolicy,
      });
      assert.strictEqual(counts.modelList, 0);
      assert.strictEqual(runtime.getModelContextWindow?.(modelSelection), 200_000);
    }),
  );

  it.effect(
    'skips no-op mcp.add and its 250ms settle sleep when MCP config is unchanged, and re-adds on credential rotation',
    () =>
      Effect.gen(function* () {
        const { adapter, mcpSessions, counts, emitExecutionComplete } = yield* makeFakeV2Harness({
          version: '2.2.5',
          getCachedModels: () => [
            {
              providerID: 'openai',
              id: 'gpt-5.4',
              name: 'GPT-5.4',
              variants: [{ id: 'high' }],
              contextWindow: 200_000,
            },
          ],
        });
        yield* mcpSessions.set({
          environmentId: EnvironmentId.make('env-test-1'),
          threadId: THREAD_ID,
          providerSessionId: SESSION_ID,
          providerInstanceId: INSTANCE_ID,
          endpoint: 'http://127.0.0.1:4321/mcp',
          authorizationHeader: 'Bearer token-1',
          browserToolsAvailable: false,
        });
        const runtime = yield* adapter.openSession({
          providerSessionId: SESSION_ID,
          threadId: THREAD_ID,
          modelSelection,
          runtimePolicy,
        });
        const terminalQueue = yield* Queue.unbounded<string>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            event.type === 'turn.terminal'
              ? Queue.offer(terminalQueue, event.status).pipe(Effect.asVoid)
              : Effect.void,
          ),
          Effect.forkScoped,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;

        // Turn 1 on < 2.2.6 registers MCP and sleeps 250ms before submitting.
        const turn1 = yield* runtime
          .startTurn(makeTurnInput(providerThread, 1, now))
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.strictEqual(counts.mcpAdd, 1);
        assert.isUndefined(turn1.pollUnsafe());
        yield* TestClock.adjust(Duration.millis(250));
        yield* Fiber.join(turn1);
        assert.strictEqual(counts.prompt, 1);
        yield* emitExecutionComplete();
        assert.strictEqual(yield* Queue.take(terminalQueue), 'completed');

        // Turn 2 with identical MCP config skips mcp.add and the 250ms sleep (completes without TestClock.adjust).
        yield* runtime.startTurn(makeTurnInput(providerThread, 2, now));
        assert.strictEqual(counts.mcpAdd, 1);
        assert.strictEqual(counts.mcpRemove, 0);
        assert.strictEqual(counts.prompt, 2);
        yield* emitExecutionComplete();
        assert.strictEqual(yield* Queue.take(terminalQueue), 'completed');

        // Turn 3 after credential rotation removes the old MCP registration, calls mcp.add, and sleeps 250ms.
        yield* mcpSessions.set({
          environmentId: EnvironmentId.make('env-test-1'),
          threadId: THREAD_ID,
          providerSessionId: SESSION_ID,
          providerInstanceId: INSTANCE_ID,
          endpoint: 'http://127.0.0.1:4321/mcp',
          authorizationHeader: 'Bearer token-2',
          browserToolsAvailable: false,
        });
        const turn3 = yield* runtime
          .startTurn(makeTurnInput(providerThread, 3, now))
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.strictEqual(counts.mcpRemove, 1);
        assert.strictEqual(counts.mcpAdd, 2);
        assert.isUndefined(turn3.pollUnsafe());
        yield* TestClock.adjust(Duration.millis(250));
        yield* Fiber.join(turn3);
        assert.strictEqual(counts.prompt, 3);
      }),
  );
});
