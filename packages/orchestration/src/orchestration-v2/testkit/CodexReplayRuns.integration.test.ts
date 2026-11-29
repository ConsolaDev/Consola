// Codex's adapter through t3's orchestration: background commands a run leaves behind, and a
// capacity retry that recovers. They sat in the adapter's tests
// (`@consola/harness-codex`'s `CodexAdapterV2.test.ts`), which name no orchestration, so they run
// here, where the orchestrator is, over Codex's replay test kit.
import { CommandId, MessageId, ProjectId, ThreadId } from '@consola/conversation';
import * as CodexReplay from '@consola/codex-protocol/replay';
import {
  backgroundCommandItem,
  backgroundExecTranscript,
  BG_NATIVE_THREAD,
  BG_NATIVE_TURN,
  BG_PROMPT,
  CODEX_TEST_MODEL_SELECTION,
  codexReplayPreamble,
  makeBackgroundStopTranscript,
  makeCodexReplayTranscript,
  makeCodexReplayTurn,
  withConfigReads,
  withReplayRequestId,
} from '@consola/harness-codex/testing';
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert, describe, it } from '@effect/vitest';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import { TestClock } from 'effect/testing';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';

import * as EffectWorker from '../EffectWorker.ts';
import * as Orchestrator from '../Orchestrator.ts';
import { layer } from './CodexOrchestratorReplayHarness.ts';
import * as ProviderReplayHarness from './ProviderReplayHarness.ts';

const replayTranscriptJson = Schema.fromJsonString(CodexReplay.CodexAppServerReplayTranscript);
const encodeReplayTranscriptJson = Schema.encodeEffect(replayTranscriptJson);
const decodeReplayTranscriptJson = Schema.decodeUnknownEffect(replayTranscriptJson);
const encodeStringJson = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

/**
 * A turn Codex fails at capacity, then the retry Consola starts and Codex completes: the
 * transcript the adapter's capacity test builds for its `recover` outcome.
 */
function capacityRecoverTranscript() {
  const scenario = 'capacity-recover';
  const nativeThreadId = `native-${scenario}`;
  const nativeTurnId = (attempt: number) => `${nativeThreadId}-${attempt}`;
  const prompt = 'Continue the task.';
  const capacityError = {
    message: 'Selected model is at capacity. Please try a different model.',
    codexErrorInfo: 'serverOverloaded',
  };
  const entries = codexReplayPreamble({ nativeThreadId, nativeTurnId: nativeTurnId(0), prompt });
  entries.push(
    {
      type: 'emit_inbound',
      frame: {
        method: 'error',
        params: {
          threadId: nativeThreadId,
          turnId: nativeTurnId(0),
          willRetry: false,
          error: capacityError,
        },
      },
    },
    {
      type: 'emit_inbound',
      frame: {
        method: 'turn/completed',
        params: {
          threadId: nativeThreadId,
          turn: {
            ...makeCodexReplayTurn({ id: nativeTurnId(0), status: 'failed' }),
            error: capacityError,
          },
        },
      },
    },
  );
  const startId = 4;
  for (const entry of codexReplayPreamble({
    nativeThreadId,
    nativeTurnId: nativeTurnId(1),
    prompt,
  }).slice(-3)) {
    if (entry.type === 'expect_outbound') {
      entries.push({
        ...entry,
        frame: {
          id: startId,
          method: 'turn/start',
          params: {
            threadId: nativeThreadId,
            input: [],
            cwd: '/workspace',
            model: 'gpt-5.4',
            approvalPolicy: 'never',
            approvalsReviewer: 'user',
            sandboxPolicy: { type: 'dangerFullAccess' },
            summary: 'auto',
            collaborationMode: { mode: 'default', settings: { model: 'gpt-5.4' } },
          },
        },
      });
    } else if (entry.type === 'emit_inbound' && entry.label === 'turn/start') {
      entries.push(withReplayRequestId(entry, startId));
    } else {
      entries.push(entry);
    }
  }
  entries.push({
    type: 'emit_inbound',
    frame: {
      method: 'turn/completed',
      params: {
        threadId: nativeThreadId,
        turn: makeCodexReplayTurn({ id: nativeTurnId(1), status: 'completed' }),
      },
    },
  });
  return { scenario, prompt, entries };
}

describe('Codex replays through the orchestration', () => {
  it.effect('recovers a terminal capacity failure with one retry, in one run', () =>
    Effect.gen(function* () {
      const { scenario, prompt, entries } = capacityRecoverTranscript();
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'consola-capacity-retry-' });
      const localTranscript = yield* decodeReplayTranscriptJson(
        (yield* encodeReplayTranscriptJson(
          makeCodexReplayTranscript({ scenario, entries }),
        )).replaceAll(yield* encodeStringJson('/workspace'), yield* encodeStringJson(cwd)),
      );
      const driver = yield* CodexReplay.makeReplayDriver(
        withConfigReads(localTranscript, 'Capacity retry'),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make('thread:capacity-retry');
        yield* orchestrator.dispatch({
          type: 'thread.create',
          commandId: CommandId.make('create-capacity-retry'),
          threadId,
          projectId: ProjectId.make('project:capacity-retry'),
          title: 'Capacity retry',
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimeMode: 'full-access',
          interactionMode: 'default',
          branch: null,
          worktreePath: cwd,
          createdBy: 'user',
          creationSource: 'web',
        });
        const retrying = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === 'turn-item.updated' &&
              event.payload.type === 'error' &&
              event.payload.retry != null &&
              event.payload.status === 'running',
          ),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* orchestrator.dispatch({
          type: 'message.dispatch',
          commandId: CommandId.make('start-capacity-retry'),
          threadId,
          messageId: MessageId.make('message:capacity-retry'),
          text: prompt,
          attachments: [],
          createdBy: 'user',
          creationSource: 'web',
          dispatchMode: { type: 'start_immediately' },
        });
        yield* worker.drain();
        yield* Fiber.join(retrying);
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
          'running',
        );
        const completed = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) => event.type === 'run.updated' && event.payload.status === 'completed',
          ),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust('2 seconds');
        yield* Fiber.join(completed);
        yield* worker.drain();
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(projection.runs.at(-1)?.status, 'completed');
        assert.deepEqual(
          projection.providerTurns.map((turn) => turn.status),
          ['failed', 'completed'],
        );
        assert.lengthOf(
          projection.messages.filter((message) => message.role === 'user'),
          1,
        );
        assert.isNull((yield* Ref.get(driver.state)).failure);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: 'codex-capacity-retry', runtimePolicyOverride: { cwd } },
            layer({ transcript: localTranscript, driver }),
            { runEffectWorker: false },
          ),
        ),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("stops a completed run's background command without a client-supplied run", () => {
    const transcript = makeBackgroundStopTranscript(true);
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'consola-bg-stop-workspace-' });
      const localTranscript = yield* decodeReplayTranscriptJson(
        (yield* encodeReplayTranscriptJson(transcript)).replaceAll(
          yield* encodeStringJson('/workspace'),
          yield* encodeStringJson(cwd),
        ),
      );
      const replayDriver = yield* CodexReplay.makeReplayDriver(
        withConfigReads(localTranscript, 'Background stop'),
      );
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      assert.equal(
        Number(yield* spawner.exitCode(ChildProcess.make('git', ['init', '--quiet'], { cwd }))),
        0,
      );
      assert.equal(
        Number(
          yield* spawner.exitCode(
            ChildProcess.make(
              'git',
              [
                '-c',
                'user.name=Test',
                '-c',
                'user.email=test@example.com',
                'commit',
                '--allow-empty',
                '--quiet',
                '-m',
                'Initial commit',
              ],
              { cwd },
            ),
          ),
        ),
        0,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make('thread:background-stop');
        yield* orchestrator.dispatch({
          type: 'thread.create',
          commandId: CommandId.make('create-background-stop'),
          threadId,
          projectId: ProjectId.make('project:background-stop'),
          title: 'Background stop',
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimeMode: 'full-access',
          interactionMode: 'default',
          branch: null,
          worktreePath: cwd,
          createdBy: 'user',
          creationSource: 'web',
        });
        const completed = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) => event.type === 'run.updated' && event.payload.status === 'completed',
          ),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* orchestrator.dispatch({
          type: 'message.dispatch',
          commandId: CommandId.make('start-background-stop'),
          threadId,
          messageId: MessageId.make('message:background-stop'),
          text: BG_PROMPT,
          attachments: [],
          createdBy: 'user',
          creationSource: 'web',
          dispatchMode: { type: 'start_immediately' },
        });
        yield* worker.drain();
        assert.isNull((yield* Ref.get(replayDriver.state)).failure);
        yield* Fiber.join(completed);
        yield* worker.drain();
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const run = projection.runs.at(-1)!;
        assert.equal(run.status, 'completed');
        assert.equal(
          (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks?.length,
          1,
        );
        const stopped = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === 'turn-item.updated' &&
              event.payload.type === 'command_execution' &&
              event.payload.status === 'interrupted',
          ),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* orchestrator.dispatch({
          type: 'thread.stop',
          commandId: CommandId.make('stop-background-command'),
          threadId,
        });
        yield* worker.drain();
        yield* Fiber.join(stopped);
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
          'completed',
        );
        assert.deepEqual(
          (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks,
          [],
        );
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: 'codex-background-stop', runtimePolicyOverride: { cwd } },
            layer({
              transcript: localTranscript,
              driver: replayDriver,
            }),
            { runEffectWorker: false },
          ),
        ),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  });

  it.effect('ends a background command when its Codex process is gone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'consola-bg-stale-workspace-' });
      const staleTranscript = makeCodexReplayTranscript({
        scenario: 'codex-bg-stop-untracked',
        entries: [
          ...backgroundExecTranscript.entries.slice(0, -1),
          { type: 'runtime_exit', status: 'success' },
        ],
      });
      const localTranscript = yield* decodeReplayTranscriptJson(
        (yield* encodeReplayTranscriptJson(staleTranscript)).replaceAll(
          yield* encodeStringJson('/workspace'),
          yield* encodeStringJson(cwd),
        ),
      );
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      for (const args of [
        ['init', '--quiet'],
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          'commit',
          '--allow-empty',
          '--quiet',
          '-m',
          'Initial commit',
        ],
      ]) {
        assert.equal(Number(yield* spawner.exitCode(ChildProcess.make('git', args, { cwd }))), 0);
      }
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make('thread:background-stop-untracked');
        yield* orchestrator.dispatch({
          type: 'thread.create',
          commandId: CommandId.make('create-background-stop-untracked'),
          threadId,
          projectId: ProjectId.make('project:background-stop-untracked'),
          title: 'Background stop untracked',
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimeMode: 'full-access',
          interactionMode: 'default',
          branch: null,
          worktreePath: cwd,
          createdBy: 'user',
          creationSource: 'web',
        });
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) => event.type === 'run.updated' && event.payload.status === 'completed',
          ),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* orchestrator.dispatch({
          type: 'message.dispatch',
          commandId: CommandId.make('start-background-stop-untracked'),
          threadId,
          messageId: MessageId.make('message:background-stop-untracked'),
          text: BG_PROMPT,
          attachments: [],
          createdBy: 'user',
          creationSource: 'web',
          dispatchMode: { type: 'start_immediately' },
        });
        yield* worker.drain();
        yield* Fiber.join(settled);
        yield* worker.drain();
        // regression: #37290 the command stayed running, and the thread waiting, until Stop.
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          projection.turnItems.flatMap((item) =>
            item.type === 'command_execution' ? [item.status] : [],
          ),
          ['interrupted'],
        );
        assert.equal(projection.runs.at(-1)?.status, 'completed');
        assert.deepEqual(
          (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks,
          [],
        );
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: 'codex-background-stop-untracked', runtimePolicyOverride: { cwd } },
            layer({
              transcript: withConfigReads(localTranscript, 'Background stop untracked'),
            }),
            { runEffectWorker: false },
          ),
        ),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("records a command's late result after its run stopped listening", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({
        prefix: 'consola-bg-late-result-workspace-',
      });
      const transcript = makeCodexReplayTranscript({
        scenario: 'codex-bg-late-result',
        entries: [
          ...backgroundExecTranscript.entries.slice(0, -1),
          {
            type: 'expect_outbound',
            label: 'list-background-terminals',
            frame: {
              id: 4,
              method: 'thread/backgroundTerminals/list',
              params: { threadId: BG_NATIVE_THREAD },
            },
          },
          {
            type: 'emit_inbound',
            label: 'list-background-terminals',
            frame: { id: 4, result: { data: [], nextCursor: null } },
          },
          {
            type: 'emit_inbound',
            label: 'item/completed/command-late',
            frame: {
              method: 'item/completed',
              params: {
                item: backgroundCommandItem('completed'),
                threadId: BG_NATIVE_THREAD,
                turnId: BG_NATIVE_TURN,
              },
            },
          },
        ],
      });
      const localTranscript = withConfigReads(
        yield* decodeReplayTranscriptJson(
          (yield* encodeReplayTranscriptJson(transcript)).replaceAll(
            yield* encodeStringJson('/workspace'),
            yield* encodeStringJson(cwd),
          ),
        ),
        'Background late result',
      );
      const released = yield* Deferred.make<void>();
      const replayDriver = yield* CodexReplay.makeReplayDriver(localTranscript, {
        beforeEmitInbound: (entry) =>
          entry.label === 'item/completed/command-late' ? Deferred.await(released) : Effect.void,
      });
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      for (const args of [
        ['init', '--quiet'],
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          'commit',
          '--allow-empty',
          '--quiet',
          '-m',
          'Initial commit',
        ],
      ]) {
        assert.equal(Number(yield* spawner.exitCode(ChildProcess.make('git', args, { cwd }))), 0);
      }
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make('thread:background-late-result');
        yield* orchestrator.dispatch({
          type: 'thread.create',
          commandId: CommandId.make('create-background-late-result'),
          threadId,
          projectId: ProjectId.make('project:background-late-result'),
          title: 'Background late result',
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimeMode: 'full-access',
          interactionMode: 'default',
          branch: null,
          worktreePath: cwd,
          createdBy: 'user',
          creationSource: 'web',
        });
        const commandStatus = (status: string) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === 'turn-item.updated' &&
                event.payload.type === 'command_execution' &&
                event.payload.status === status,
            ),
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
        const cancelled = yield* commandStatus('cancelled');
        yield* orchestrator.dispatch({
          type: 'message.dispatch',
          commandId: CommandId.make('start-background-late-result'),
          threadId,
          messageId: MessageId.make('message:background-late-result'),
          text: BG_PROMPT,
          attachments: [],
          createdBy: 'user',
          creationSource: 'web',
          dispatchMode: { type: 'start_immediately' },
        });
        yield* worker.drain();
        yield* Fiber.join(cancelled);
        yield* worker.drain();
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
          'completed',
        );
        assert.deepEqual(
          (yield* orchestrator.getThreadShell(threadId))?.pendingBackgroundTasks,
          [],
        );
        const completed = yield* commandStatus('completed');
        yield* Deferred.succeed(released, undefined);
        yield* Fiber.join(completed);
        yield* worker.drain();
        assert.isNull((yield* Ref.get(replayDriver.state)).failure);
        assert.deepEqual(
          (yield* orchestrator.getThreadProjection(threadId)).turnItems.flatMap((item) =>
            item.type === 'command_execution' ? [[item.status, item.exitCode, item.output]] : [],
          ),
          [['completed', 0, 'CODEX_BG_WAKE_DONE\n']],
        );
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: 'codex-background-late-result', runtimePolicyOverride: { cwd } },
            layer({ transcript: localTranscript, driver: replayDriver }),
            { runEffectWorker: false },
          ),
        ),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
