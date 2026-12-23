import {
  CheckpointId,
  CommandId,
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from '@consola/conversation';
import type {
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2Run,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  RuntimeMode,
} from '@consola/conversation';
import type { OrchestratorV2ScenarioResult } from '@consola/orchestration/testing';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as PubSub from 'effect/PubSub';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SqlClient from 'effect/sql/SqlClient';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import { projectThreadProjectionForWire } from '@consola/orchestration/orchestration-v2/WireProjection.ts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { hostCommandId, hostMessageId, OFFERED_COMMANDS } from '../core/commandPolicy.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import {
  foldThreadStream,
  projectionJson,
  quietSequence,
  storedProjection,
} from '../testing/conversationRecord.ts';
import { isolateMachine } from '../testing/machine.ts';
import {
  loadReplay,
  REPLAY_TIMEOUT_MS,
  REPLAY_TITLE,
  replayClaudeDriver,
  sendMessage,
  sessionSpec,
  statuses,
  waitForSnapshot,
  withState,
} from '../testing/replay.ts';
import { lastRunStatus } from '../session/runtime/agentRun.ts';
import { layerComposition } from './orchestration.ts';
import * as ThreadRuntime from './threadRuntime.ts';

/**
 * Each test runs on a machine of its own, set on this process's environment: a temporary home, no
 * CLI config or login variables, and fake `claude`, `codex`, `opencode` and `pi` first on the
 * PATH, which record each call and fail; every recorded call must have seen the test's home
 * (`../testing/machine.ts`). Outside a test, the process has a home and fake CLIs of its own,
 * and any CLI run on those fails the file (`../testing/setup.ts`).
 */
const machine = isolateMachine();

/**
 * Every request the code under test makes through `fetch` (t3's HTTP client uses it). A test
 * fails when one was made: these tests run offline.
 */
const fetched: string[] = [];
beforeAll(() => {
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    fetched.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return Promise.reject(new Error('These tests make no network request.'));
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  const made = fetched.splice(0);
  expect(made).toEqual([]);
});

type Replay = {
  readonly spec: SessionSpec;
  readonly handle: ThreadRuntime.ThreadHandle;
  /** The fixture's first message, as t3's scenario sends it. */
  readonly prompt: OrchestrationV2Command;
  /** t3's own checks of this replay, from the fixture's `claude_output.ts`. */
  readonly assertT3Output: Effect.Effect<void, ThreadRuntime.ThreadRuntimeError>;
  /** Each thread title t3 asked the replayed Claude instance for (`replayClaudeDriver`). */
  readonly titleRequests: readonly ModelSelection[];
  /**
   * The orchestrator, as a program's addition is handed it (`SessionAddition.open`), for a test
   * that dispatches what the host dispatches itself, past `dispatch`: only with `asProgram`.
   */
  readonly orchestrator: ThreadRuntime.OpenedThread['orchestrator'] | undefined;
};

/** An addition that starts no thread of its own: the session opened as a program opens one. */
const NO_CHILDREN: ThreadRuntime.ChildThreads = { child: () => undefined };

/**
 * Opens a session on t3's production orchestration whose Claude driver replays the recorded
 * Claude variant of one of t3's fixtures, in a git workspace of its own, and runs `body` on it.
 *
 * `runtimeMode` is for a fixture recorded in another mode than the host's `approval-required`;
 * t3's recorded first frame (the Agent SDK options) must match, or the replay refuses it.
 */
const withReplay = <A, E>(
  name: string,
  runtimeMode: RuntimeMode | undefined,
  body: (replay: Replay) => Effect.Effect<A, E, Scope.Scope>,
  { asProgram = false }: { readonly asProgram?: boolean } = {},
) =>
  Effect.gen(function* () {
    const { variant, transcript, text, cwd } = yield* loadReplay(name);
    const titleRequests: ModelSelection[] = [];
    return yield* withState((stateDir) =>
      Effect.gen(function* () {
        const spec = sessionSpec(name, cwd, variant.modelSelection);
        const runtime = yield* ThreadRuntime.ThreadRuntime;
        let orchestrator: Replay['orchestrator'];
        const handle = asProgram
          ? (yield* runtime.openWith(spec, {
              open: (thread) =>
                Effect.sync(() => {
                  orchestrator = thread.orchestrator;
                  return NO_CHILDREN;
                }),
            })).handle
          : yield* runtime.open(spec);
        const assertT3Output = scenarioResult(handle).pipe(
          Effect.map((result) => variant.assertOutput(result, transcript)),
        );
        const prompt = sendMessage(spec, text, variant.modelSelection);
        return yield* body({ spec, handle, prompt, assertT3Output, titleRequests, orchestrator });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          ThreadRuntime.layerForTests(
            { stateDir },
            {
              drivers: [replayClaudeDriver(transcript, titleRequests)],
              ...(runtimeMode === undefined ? {} : { runtimeMode }),
            },
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.runPromise);

/**
 * What a queued run let go turns into: a turn on its way. The recording holds no second turn, so
 * the replay fails it soon after; waiting for that would fail the test with the replay's error,
 * so what is checked is that it left the queue for a turn.
 */
const STARTED = ['preparing', 'starting', 'running'];

/** The run that carries message `messageId`, as the projection holds it now. */
const runOf = (
  projection: OrchestrationV2ThreadProjection,
  messageId: string,
): OrchestrationV2Run | undefined => projection.runs.find((run) => run.userMessageId === messageId);

/**
 * Runs the fixture's turn, queues `texts` behind it as the composer queues a message while a turn
 * runs (`queue_after_active`), then stops the turn as the composer's Stop does (`holdQueue`), and
 * answers the queued runs, held, once the turn is interrupted. `turn_interrupt` recorded the stop;
 * a queued run sends the provider nothing while it waits, so the replay sees only what it recorded.
 */
const stopHoldingQueue = Effect.fn('stopHoldingQueue')(function* (
  { spec, handle, prompt }: Replay,
  texts: readonly string[],
) {
  const threadId = ThreadId.make(spec.sessionId);
  yield* handle.dispatch(prompt).pipe(Effect.forkScoped);
  const running = yield* waitForSnapshot(handle, (current) =>
    current.providerTurns.some((turn) => turn.status === 'running'),
  );
  const runId = running.runs[0]?.id;
  if (runId === undefined) return yield* Effect.die(new Error('no run'));
  const messageIds = texts.map((_, index) => `message:${spec.sessionId}:queued-${index + 1}`);
  for (const [index, text] of texts.entries()) {
    yield* handle.dispatch({
      type: 'message.dispatch',
      createdBy: 'user',
      creationSource: 'web',
      commandId: CommandId.make(`command:${spec.sessionId}:queued-${index + 1}`),
      threadId,
      messageId: MessageId.make(messageIds[index] ?? ''),
      text,
      attachments: [],
      dispatchMode: { type: 'queue_after_active' },
    });
  }
  yield* handle.dispatch({
    type: 'run.interrupt',
    commandId: CommandId.make(`command:${spec.sessionId}:interrupt-1`),
    threadId,
    runId,
    holdQueue: true,
  });
  const held = yield* waitForSnapshot(
    handle,
    (current) =>
      current.runs.find((run) => run.id === runId)?.status === 'interrupted' &&
      messageIds.every((messageId) => {
        const queued = runOf(current, messageId);
        return queued?.status === 'queued' && queued.queueHeld === true;
      }),
  );
  const queuedRunIds = messageIds.map((messageId) => {
    const queued = runOf(held, messageId);
    if (queued === undefined) throw new Error(`no run for ${messageId}`);
    return queued.id;
  });
  return { threadId, messageIds, queuedRunIds };
});

/**
 * What t3's scenario runner hands a fixture's `assertOutput`, read from the handle: the thread's
 * stored events in sequence and its projection. The host serves one thread and no thread list,
 * so its shell snapshot lists none.
 *
 * t3's scenario stores nothing before its thread, so it checks the sequences run 1, 2, 3, …; a
 * host files its project first, so the thread's events start one later. They are numbered from
 * 1 here, after checking they have no gap.
 */
const scenarioResult = Effect.fn('scenarioResult')(function* (
  handle: ThreadRuntime.ThreadHandle,
): Effect.fn.Return<OrchestratorV2ScenarioResult, ThreadRuntime.ThreadRuntimeError> {
  const through = handle.snapshotSequence();
  const projection = handle.snapshot();
  const stored = Array.from(
    yield* handle.events().pipe(
      Stream.takeUntil((event) => event.sequence >= through),
      Stream.runCollect,
    ),
  );
  const first = stored[0]?.sequence ?? 1;
  expect(stored.map((event) => event.sequence)).toEqual(stored.map((_, index) => first + index));
  const storedEvents = stored.map((event, index) => ({ ...event, sequence: index + 1 }));
  return {
    storedEvents,
    domainEvents: storedEvents.map((stored) => stored.event),
    projections: new Map([[projection.thread.id, projection]]),
    shellSnapshot: {
      schemaVersion: 1,
      snapshotSequence: through,
      threads: [],
      archivedThreads: [],
    },
    capturedShellSnapshots: new Map(),
  };
});

describe('ThreadRuntime', () => {
  it(
    'opens a thread in approval-required mode, with the session id as its id',
    () =>
      withState((stateDir) =>
        Effect.gen(function* () {
          const spec = sessionSpec('defaults', stateDir);
          const handle = yield* (yield* ThreadRuntime.ThreadRuntime).open(spec);
          expect(handle.snapshot().thread.id).toBe(spec.sessionId);
          expect(handle.snapshot().thread.runtimeMode).toBe('approval-required');
          expect(ThreadRuntime.HOST_RUNTIME_MODE).toBe('approval-required');
        }).pipe(Effect.scoped, Effect.provide(ThreadRuntime.layer({ stateDir }))),
      ).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'fails `ended` once the stream that keeps its snapshot current ends, and only then',
    () =>
      withState((stateDir) =>
        Effect.gen(function* () {
          const spec = sessionSpec('stream-ends', stateDir);
          const handle = yield* (yield* ThreadRuntime.ThreadRuntime).open(spec);
          const ended = yield* Effect.flip(handle.ended);
          expect(ended).toBeInstanceOf(ThreadRuntime.ThreadStreamEnded);
          expect(ended.message).toBe(
            `Session ${spec.sessionId} stopped: its thread's event stream ended, so what it shows would go stale.`,
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(ThreadRuntime.layerForTests({ stateDir }, { endEventsAfter: 0 })),
        ),
      ).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'keeps `ended` pending while the stream runs, and says nothing when its scope closes',
    () =>
      withState((stateDir) =>
        Effect.gen(function* () {
          const logged: string[] = [];
          const spec = sessionSpec('stream-runs', stateDir);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* (yield* ThreadRuntime.ThreadRuntime).open(spec);
              const early = yield* handle.ended.pipe(Effect.timeoutOption(Duration.millis(500)));
              expect(Option.isNone(early)).toBe(true);
            }),
          ).pipe(
            Effect.provide(
              Logger.layer([
                Logger.make(({ message }) => {
                  logged.push((Array.isArray(message) ? message : [message]).map(String).join(' '));
                }),
              ]),
            ),
          );
          expect(logged.filter((line) => /event stream/i.test(line))).toEqual([]);
        }).pipe(Effect.provide(ThreadRuntime.layer({ stateDir }))),
      ).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'refuses every command once its session is closed, and says so on `closed`',
    () =>
      withState((stateDir) =>
        Effect.gen(function* () {
          const spec = sessionSpec('closed', stateDir);
          const handle = yield* Effect.scoped(
            Effect.gen(function* () {
              const opened = yield* (yield* ThreadRuntime.ThreadRuntime).open(spec);
              const early = yield* opened.closed.pipe(Effect.timeoutOption(Duration.millis(200)));
              expect(Option.isNone(early)).toBe(true);
              return opened;
            }),
          );
          // The scope closed: `closed` has completed, and no command reaches t3 any more.
          yield* handle.closed.pipe(Effect.timeout(Duration.seconds(1)));
          const refused = yield* Effect.flip(
            handle.dispatch(
              sendMessage(spec, 'Say hello to Acme.', {
                instanceId: ProviderInstanceId.make('claudeAgent'),
                model: 'claude-sonnet-4-6',
              }),
            ),
          );
          expect(refused).toBeInstanceOf(ThreadRuntime.SessionClosed);
          expect(refused.message).toBe(
            `Session ${spec.sessionId} is closed: it takes no more commands.`,
          );
        }).pipe(Effect.provide(ThreadRuntime.layer({ stateDir }))),
      ).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );

  // `simple` and `turn_interrupt` were recorded in full access (Claude's `bypassPermissions`);
  // under the host's approval-required mode their first frame would not match the recording.
  it(
    'simple: a message gets one answer, the run completes, and t3 titles the thread',
    () =>
      withReplay('simple', 'full-access', ({ handle, prompt, assertT3Output, titleRequests }) =>
        Effect.gen(function* () {
          const sentAt = yield* Clock.currentTimeMillis;
          const before = handle.snapshotSequence();

          yield* handle.dispatch(prompt);
          const projection = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('completed'),
          );

          expect(statuses(projection)).toEqual(['completed']);
          const types = projection.turnItems.map((item) => item.type);
          expect(types.filter((type) => type === 'user_message')).toHaveLength(1);
          expect(types.filter((type) => type === 'assistant_message')).toHaveLength(1);
          const answer = projection.turnItems.find((item) => item.type === 'assistant_message');
          expect(answer?.type === 'assistant_message' && answer.text).toContain(
            'fixture simple ok',
          );
          expect(handle.lastActivityMs()).toBeGreaterThanOrEqual(sentAt);

          // Events after a snapshot's sequence continue it exactly: none missed, none repeated.
          const through = handle.snapshotSequence();
          const after = Array.from(
            yield* handle.events(before).pipe(
              Stream.takeUntil((stored) => stored.sequence >= through),
              Stream.runCollect,
            ),
          ).map((stored) => stored.sequence);
          expect(after).toEqual(
            Array.from({ length: through - before }, (_, index) => before + 1 + index),
          );

          // t3's title generation runs, through the session's own provider: the state folder
          // names no title model (t3 would ask Codex), so the host pointed titles at Claude.
          const titled = yield* waitForSnapshot(
            handle,
            (current) => current.thread.title === REPLAY_TITLE,
          );
          expect(titled.thread.title).toBe(REPLAY_TITLE);
          expect(titleRequests).toEqual([{ instanceId: 'claudeAgent', model: 'claude-haiku-5-5' }]);
          yield* assertT3Output;
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'turn_interrupt: interrupting the run leaves it interrupted',
    () =>
      withReplay('turn_interrupt', 'full-access', ({ spec, handle, prompt, assertT3Output }) =>
        Effect.gen(function* () {
          yield* handle.dispatch(prompt).pipe(Effect.forkScoped);
          // Interrupt once the provider turn runs, as t3's scenario does (`await_run_steerable`).
          const running = yield* waitForSnapshot(handle, (current) =>
            current.providerTurns.some((turn) => turn.status === 'running'),
          );
          const runId = running.runs[0]?.id;
          if (runId === undefined) return yield* Effect.die(new Error('no run'));

          yield* handle.dispatch({
            type: 'run.interrupt',
            commandId: CommandId.make(`command:${spec.sessionId}:interrupt-1`),
            threadId: ThreadId.make(spec.sessionId),
            runId,
          });
          const projection = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('interrupted'),
          );

          expect(statuses(projection)).toEqual(['interrupted']);
          yield* assertT3Output;
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  // The queue behind a turn (`queue.resume`, `queued-run.start`, `queued-run.cancel`): what the
  // composer's Run now and Remove send once a stop held the queue. Neither held message is sent to
  // the provider before it is let go; one that is starts a second turn the recording does not
  // have, so what is checked is that the host ran the command: the run left the held queue.
  it(
    'turn_interrupt: a stop holds the queue; queued-run.cancel removes a held message and queued-run.start runs one',
    () =>
      withReplay('turn_interrupt', 'full-access', (replay) =>
        Effect.gen(function* () {
          const { handle, spec } = replay;
          const { threadId, messageIds, queuedRunIds } = yield* stopHoldingQueue(replay, [
            'Then open a pull request',
            'And tag the release',
          ]);
          const [first, second] = queuedRunIds;
          if (first === undefined || second === undefined) return;

          yield* handle.dispatch({
            type: 'queued-run.cancel',
            commandId: CommandId.make(`command:${spec.sessionId}:remove-1`),
            threadId,
            runId: second,
          });
          const removed = yield* waitForSnapshot(
            handle,
            (current) => runOf(current, messageIds[1] ?? '')?.status !== 'queued',
          );
          expect(runOf(removed, messageIds[1] ?? '')?.status).toBe('cancelled');
          // The other stays where the stop left it: queued, and held.
          expect(runOf(removed, messageIds[0] ?? '')).toMatchObject({
            status: 'queued',
            queueHeld: true,
          });

          yield* handle.dispatch({
            type: 'queued-run.start',
            commandId: CommandId.make(`command:${spec.sessionId}:run-now-1`),
            threadId,
            runId: first,
          });
          const started = yield* waitForSnapshot(
            handle,
            (current) => runOf(current, messageIds[0] ?? '')?.status !== 'queued',
          );
          const run = runOf(started, messageIds[0] ?? '');
          expect(STARTED).toContain(run?.status);
          expect(run?.queueHeld).not.toBe(true);
          expect(runOf(started, messageIds[1] ?? '')?.status).toBe('cancelled');
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'turn_interrupt: queue.resume lets the queue a stop held go',
    () =>
      withReplay('turn_interrupt', 'full-access', (replay) =>
        Effect.gen(function* () {
          const { handle, spec } = replay;
          const { threadId, messageIds } = yield* stopHoldingQueue(replay, [
            'Then open a pull request',
          ]);
          // Still held a while later: only the person lets it go.
          yield* Effect.sleep(Duration.millis(200));
          const held = handle.snapshot();
          expect(runOf(held, messageIds[0] ?? '')).toMatchObject({
            status: 'queued',
            queueHeld: true,
          });
          // What a composer lists a queued message by (conversation-ui's `composerFacts`): its
          // run and its message. It has no turn item until its turn starts.
          expect(held.messages.find((message) => message.id === messageIds[0])?.text).toBe(
            'Then open a pull request',
          );
          expect(
            held.turnItems.some(
              (item) => item.type === 'user_message' && item.messageId === messageIds[0],
            ),
          ).toBe(false);

          yield* handle.dispatch({
            type: 'queue.resume',
            commandId: CommandId.make(`command:${spec.sessionId}:resume-1`),
            threadId,
          });
          const resumed = yield* waitForSnapshot(
            handle,
            (current) => runOf(current, messageIds[0] ?? '')?.status !== 'queued',
          );
          const run = runOf(resumed, messageIds[0] ?? '');
          expect(STARTED).toContain(run?.status);
          expect(run?.queueHeld).not.toBe(true);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  // Send now: the recording holds the second message offered into the running turn, so the replay
  // itself checks that the provider got it there, once.
  it(
    'message_steering: a queued message is sent into the running turn, and drawn once',
    () =>
      withReplay('message_steering', 'full-access', ({ handle, spec, prompt }) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(spec.sessionId);
          const messageId = `message:${spec.sessionId}:queued-1`;
          yield* handle.dispatch(prompt).pipe(Effect.forkScoped);
          const running = yield* waitForSnapshot(handle, (current) =>
            current.providerTurns.some((turn) => turn.status === 'running'),
          );
          const targetRunId = running.runs[0]?.id;
          if (targetRunId === undefined) return yield* Effect.die(new Error('no run'));
          yield* handle.dispatch({
            type: 'message.dispatch',
            createdBy: 'user',
            creationSource: 'web',
            commandId: CommandId.make(`command:${spec.sessionId}:queued-1`),
            threadId,
            messageId: MessageId.make(messageId),
            text: 'Actually, respond with exactly: steering fixture observed',
            attachments: [],
            dispatchMode: { type: 'queue_after_active' },
          });
          const queued = yield* waitForSnapshot(
            handle,
            (current) => runOf(current, messageId)?.status === 'queued',
          );
          const queuedRunId = runOf(queued, messageId)?.id;
          if (queuedRunId === undefined) return yield* Effect.die(new Error('not queued'));

          const elsewhere = yield* handle
            .dispatch({
              type: 'queued-message.promote-to-steer',
              commandId: CommandId.make(`command:${spec.sessionId}:send-now-elsewhere`),
              threadId,
              queuedRunId,
              targetRunId: queuedRunId,
            })
            .pipe(Effect.flip);
          expect(elsewhere).toBeInstanceOf(ThreadRuntime.NotTheTurnUnderWay);

          yield* handle.dispatch({
            type: 'queued-message.promote-to-steer',
            commandId: CommandId.make(`command:${spec.sessionId}:send-now-1`),
            threadId,
            queuedRunId,
            targetRunId,
          });
          const done = yield* waitForSnapshot(
            handle,
            (current) => current.runs.find((run) => run.id === targetRunId)?.status === 'completed',
          );
          expect(done.runs.find((run) => run.id === queuedRunId)?.status).toBe('cancelled');
          // An agent run reads its result by the turn, not by the queued run the send cancelled.
          expect(lastRunStatus(done.runs)).toBe('completed');
          expect(done.providerTurns).toHaveLength(1);
          const drawn = done.visibleTurnItems.filter(
            ({ item }) => item.type === 'user_message' && item.messageId === messageId,
          );
          expect(drawn).toHaveLength(1);
          expect(drawn[0]?.item).toMatchObject({
            runId: targetRunId,
            inputIntent: 'promoted_queued_to_steer',
          });
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  // An agent run queues each dispatched agent's report, and a person's follow-up, into the
  // orchestrator's thread under the host's own ids (`session/runtime/agentRun.ts`), and marks a
  // report delivered as it queues it: a client that removed one, or ran it out of its order, would
  // take from the orchestrator what it was told it would read.
  it(
    'turn_interrupt: refuses to remove or start a queued message the host dispatched itself',
    () =>
      withReplay(
        'turn_interrupt',
        'full-access',
        ({ spec, handle, prompt, orchestrator }) =>
          Effect.gen(function* () {
            if (orchestrator === undefined) return yield* Effect.die(new Error('no orchestrator'));
            const threadId = ThreadId.make(spec.sessionId);
            yield* handle.dispatch(prompt).pipe(Effect.forkScoped);
            yield* waitForSnapshot(handle, (current) =>
              current.providerTurns.some((turn) => turn.status === 'running'),
            );
            const reportId = hostMessageId(spec.sessionId, 'report:run-sprocket-review');
            yield* orchestrator.dispatch({
              type: 'message.dispatch',
              createdBy: 'user',
              creationSource: 'web',
              commandId: CommandId.make(
                hostCommandId(spec.sessionId, 'report:run-sprocket-review'),
              ),
              threadId,
              messageId: MessageId.make(reportId),
              text: 'Report from agent `reviewer` (id review-1, status completed): looks good.',
              attachments: [],
              dispatchMode: { type: 'queue_after_active' },
            });
            const running = yield* waitForSnapshot(
              handle,
              (current) => runOf(current, reportId)?.status === 'queued',
            );
            const runId = runOf(running, reportId)?.id;
            const turnId = running.runs[0]?.id;
            if (runId === undefined || turnId === undefined) {
              return yield* Effect.die(new Error('no queued report'));
            }
            // Stopped as the composer stops a turn, the report is held, as a person's message is.
            yield* handle.dispatch({
              type: 'run.interrupt',
              commandId: CommandId.make(`command:${spec.sessionId}:interrupt-1`),
              threadId,
              runId: turnId,
              holdQueue: true,
            });
            yield* waitForSnapshot(
              handle,
              (current) =>
                current.runs.find((run) => run.id === turnId)?.status === 'interrupted' &&
                runOf(current, reportId)?.queueHeld === true,
            );

            for (const type of ['queued-run.cancel', 'queued-run.start'] as const) {
              const refused = yield* Effect.flip(
                handle.dispatch({
                  type,
                  commandId: CommandId.make(`command:${spec.sessionId}:${type}`),
                  threadId,
                  runId,
                }),
              );
              expect(refused).toBeInstanceOf(ThreadRuntime.QueuedRunRefused);
              expect(refused).toMatchObject({ commandType: type });
            }
            const notSent = yield* Effect.flip(
              handle.dispatch({
                type: 'queued-message.promote-to-steer',
                commandId: CommandId.make(`command:${spec.sessionId}:send-now`),
                threadId,
                queuedRunId: runId,
                targetRunId: turnId,
              }),
            );
            expect(notSent).toBeInstanceOf(ThreadRuntime.QueuedRunRefused);
            expect(runOf(handle.snapshot(), reportId)?.status).toBe('queued');
          }),
        { asProgram: true },
      ),
    REPLAY_TIMEOUT_MS,
  );

  // Review Focus 3: an approval that arrives while no client is connected.
  //
  // The brief named `tool_call_read_only`, but t3's Claude variant of it asks for nothing: it was
  // recorded under a read-only sandbox that never asks (`READ_ONLY_NEVER_POLICY`), and its
  // `claude_output.ts` asserts zero runtime requests. It cannot be replayed here at all: t3's
  // production runtime policy (`RuntimePolicy.layerFromProjectStore`) takes a thread's mode and
  // folder, never a sandbox, so its first frame would not match. `tool_call_denied_write` is the
  // Claude fixture recorded in the host's own mode (an approval policy that asks, a writable
  // workspace): one file-change request, declined, and the turn completes.
  it(
    'tool_call_denied_write: an approval waits in the snapshot with no subscriber, then resolves',
    () =>
      withReplay('tool_call_denied_write', undefined, ({ spec, handle, prompt, assertT3Output }) =>
        Effect.gen(function* () {
          expect(handle.snapshot().thread.runtimeMode).toBe('approval-required');
          yield* handle.dispatch(prompt).pipe(Effect.forkScoped);
          // Nothing reads `events` here: the request reaches the snapshot by itself.
          const waiting = yield* waitForSnapshot(handle, (current) =>
            current.runtimeRequests.some((request) => request.status === 'pending'),
          );
          const request = waiting.runtimeRequests.find(
            (candidate) => candidate.status === 'pending',
          );
          if (request === undefined) return yield* Effect.die(new Error('no request'));
          expect(statuses(waiting)).not.toContain('completed');

          // Still pending a while later: only the person answers it.
          yield* Effect.sleep(Duration.millis(200));
          const later = handle.snapshot();
          expect(
            later.runtimeRequests.find((candidate) => candidate.id === request.id)?.status,
          ).toBe('pending');
          expect(statuses(later)).not.toContain('completed');

          yield* handle.dispatch({
            type: 'runtime-request.respond',
            commandId: CommandId.make(`command:${spec.sessionId}:respond-1`),
            threadId: ThreadId.make(spec.sessionId),
            requestId: request.id,
            decision: 'decline',
          });
          const projection = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('completed'),
          );

          expect(projection.runtimeRequests.map((candidate) => candidate.status)).toEqual([
            'resolved',
          ]);
          expect(statuses(projection)).toEqual(['completed']);
          yield* assertT3Output;
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'tool_call_denied_write: nothing joins a turn that waits on the person',
    () =>
      withReplay('tool_call_denied_write', undefined, ({ spec, handle, prompt }) =>
        Effect.gen(function* () {
          yield* handle.dispatch(prompt).pipe(Effect.forkScoped);
          const later = yield* waitForSnapshot(handle, (current) =>
            current.runtimeRequests.some((request) => request.status === 'pending'),
          );
          const request = later.runtimeRequests.find((candidate) => candidate.status === 'pending');
          if (request === undefined) return yield* Effect.die(new Error('no request'));
          // Nothing joins the waiting turn: a message asked to steer queues, and one queued is
          // not sent in.
          const threadId = ThreadId.make(spec.sessionId);
          const steers = [
            ['intent', { deliveryIntent: 'steer', dispatchMode: { type: 'start_immediately' } }],
            [
              'active',
              {
                dispatchMode: {
                  type: 'steer_active',
                  targetRunId: later.runs[0]?.id ?? RunId.make('none'),
                },
              },
            ],
          ] as const;
          for (const [key, mode] of steers) {
            yield* handle.dispatch({
              type: 'message.dispatch',
              createdBy: 'user',
              creationSource: 'web',
              commandId: CommandId.make(`command:${spec.sessionId}:steer-${key}`),
              threadId,
              messageId: MessageId.make(`message:${spec.sessionId}:steer-${key}`),
              text: 'Taller, not wider',
              attachments: [],
              ...mode,
            });
            const run = runOf(handle.snapshot(), `message:${spec.sessionId}:steer-${key}`);
            expect(run?.status, key).toBe('queued');
            expect(run?.steerWhenReadyRunId, key).toBeUndefined();
            if (run === undefined) continue;
            const refused = yield* handle
              .dispatch({
                type: 'queued-message.promote-to-steer',
                commandId: CommandId.make(`command:${spec.sessionId}:promote-${key}`),
                threadId,
                queuedRunId: run.id,
                targetRunId: later.runs[0]?.id ?? run.id,
              })
              .pipe(Effect.flip);
            expect(refused).toBeInstanceOf(ThreadRuntime.TurnWaitsOnPerson);
            yield* handle.dispatch({
              type: 'queued-run.cancel',
              commandId: CommandId.make(`command:${spec.sessionId}:drop-${key}`),
              threadId,
              runId: run.id,
            });
          }
          expect(
            handle.snapshot().runtimeRequests.find((candidate) => candidate.id === request.id)
              ?.status,
          ).toBe('pending');

          yield* handle.dispatch({
            type: 'runtime-request.respond',
            commandId: CommandId.make(`command:${spec.sessionId}:respond-1`),
            threadId,
            requestId: request.id,
            decision: 'decline',
          });
          yield* waitForSnapshot(handle, (current) => statuses(current).includes('completed'));
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  // An ended session's record (`@consola/conversation/conversationRecord`): the thread's stored
  // events, kept in JSON, fold back to what a client watching the session folded live. Over the
  // host's socket, with t3's client, in `rpcServer.test.ts`; here, a fixture with an approval.
  it(
    'tool_call_denied_write: its record, read back, folds to the projection a client watching it folded',
    () =>
      withReplay('tool_call_denied_write', undefined, ({ spec, handle, prompt }) =>
        Effect.gen(function* () {
          // A client joining as the session starts: the snapshot then, read with its sequence,
          // and every event after it, as the host's socket sends them (`rpcServer.ts`).
          const joinedAt = handle.snapshotSequence();
          const joined: OrchestrationV2ThreadStreamItem = {
            kind: 'snapshot',
            snapshotSequence: joinedAt,
            projection: projectThreadProjectionForWire(handle.snapshot()),
          };

          yield* handle.dispatch(prompt).pipe(Effect.forkScoped);
          const waiting = yield* waitForSnapshot(handle, (current) =>
            current.runtimeRequests.some((request) => request.status === 'pending'),
          );
          const request = waiting.runtimeRequests.find(
            (candidate) => candidate.status === 'pending',
          );
          if (request === undefined) return yield* Effect.die(new Error('no request'));
          yield* handle.dispatch({
            type: 'runtime-request.respond',
            commandId: CommandId.make(`command:${spec.sessionId}:respond-1`),
            threadId: ThreadId.make(spec.sessionId),
            requestId: request.id,
            decision: 'decline',
          });
          yield* waitForSnapshot(handle, (current) => statuses(current).includes('completed'));
          const through = yield* quietSequence(handle);
          const after = Array.from(
            yield* handle.events(joinedAt).pipe(
              Stream.takeUntil((stored) => stored.sequence >= through),
              Stream.runCollect,
            ),
          );
          const live = foldThreadStream([
            joined,
            ...after.map(
              ({ sequence, event }): OrchestrationV2ThreadStreamItem => ({
                kind: 'event',
                sequence,
                event,
              }),
            ),
          ]);

          const stored = yield* storedProjection(handle, spec.sessionId, through);

          expect(stored?.runtimeRequests.map((candidate) => candidate.status)).toEqual([
            'resolved',
          ]);
          expect(stored?.runs.map((run) => run.status)).toEqual(['completed']);
          expect(projectionJson(stored)).toEqual(projectionJson(live));
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  describe('with the person’s CLI (the session’s guarded driver)', () => {
    /** Runs `body` on a session over t3's real drivers, with `settings` in t3's settings file. */
    const withHostSession = <A, E>(
      settings: Record<string, unknown>,
      body: (session: {
        spec: SessionSpec;
        handle: ThreadRuntime.ThreadHandle;
      }) => Effect.Effect<A, E, Scope.Scope>,
    ) => {
      return withState(
        (stateDir) =>
          Effect.gen(function* () {
            const spec = sessionSpec('host', stateDir);
            const handle = yield* (yield* ThreadRuntime.ThreadRuntime).open(spec);
            return yield* body({ spec, handle });
          }).pipe(Effect.scoped, Effect.provide(ThreadRuntime.layer({ stateDir }))),
        settings,
      ).pipe(Effect.runPromise);
    };

    /** Every enabled instance would probe if hydrated: t3 leaves OpenCode and Pi off, so on. */
    const EVERY_PROVIDER_ON = {
      providerInstances: {
        opencode: { driver: 'opencode', enabled: true },
        pi: { driver: 'pi', enabled: true },
      },
    };

    it(
      'a Claude session hydrates only Claude: only the fake claude is probed, with the test’s home',
      () =>
        withHostSession(EVERY_PROVIDER_ON, ({ handle }) =>
          Effect.gen(function* () {
            // The provider list t3 serves (and the model picker offers) names only the session's.
            const providers = yield* handle.server.providers.getProviders;
            expect(providers.map((provider) => provider.instanceId)).toEqual(['claudeAgent']);

            // Hydration probes the CLI; on this machine each CLI is a fake that records its calls.
            const probed = () => new Set(machine.calls().map((call) => call.cli));
            yield* Effect.gen(function* () {
              while (!probed().has('claude')) yield* Effect.sleep(Duration.millis(20));
            }).pipe(Effect.timeout(Duration.seconds(20)), Effect.orDie);
            // Every hydrated CLI probes at once, and t3's Codex installation service probes
            // `codex` as it is built: a second CLI would have been called by now.
            yield* Effect.sleep(Duration.seconds(2));
            expect([...probed()]).toEqual(['claude']);
            for (const call of machine.calls()) {
              expect(call).toMatchObject({
                home: machine.home(),
                claudeConfigDir: '',
                codexHome: '',
              });
            }
          }),
        ),
      REPLAY_TIMEOUT_MS,
    );

    it.each([
      [
        'names none (t3 would ask Codex)',
        {},
        { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' },
      ],
      [
        'already names the session’s instance',
        { textGenerationModelSelection: { instanceId: 'claudeAgent', model: 'claude-sonnet-5-5' } },
        { instanceId: 'claudeAgent', model: 'claude-sonnet-5-5' },
      ],
      [
        'names another provider',
        { textGenerationModelSelection: { instanceId: 'codex', model: 'gpt-6-luna' } },
        { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' },
      ],
    ] as const)(
      'titles go to the session’s provider when the state folder %s',
      (_case, settings, expected) =>
        withHostSession(settings, ({ handle }) =>
          Effect.gen(function* () {
            const read = yield* handle.server.settings;
            expect(read.textGenerationModelSelection).toMatchObject(expected);
          }),
        ),
      REPLAY_TIMEOUT_MS,
    );

    /** A side chat's start, as `/side` sends it (conversation-client `forkSideChat`). */
    const sideChatFork = (
      spec: SessionSpec,
      key: string,
      extra: Partial<Extract<OrchestrationV2Command, { type: 'thread.fork' }>> = {},
    ): OrchestrationV2Command => ({
      type: 'thread.fork',
      createdBy: 'user',
      creationSource: 'web',
      commandId: CommandId.make(`command:${spec.sessionId}:fork-${key}`),
      sourceThreadId: ThreadId.make(spec.sessionId),
      targetThreadId: ThreadId.make(`${spec.sessionId}-side-${key}`),
      sourcePoint: { type: 'latest_stable' },
      title: 'Side chat',
      sideChat: true,
      ...extra,
    });

    /** What `dispatch` failed with, or undefined when it did not. */
    const refusalOf = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.exit,
        Effect.map((exit) =>
          Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined,
        ),
      );

    it(
      'starts a side chat of the session’s own thread, lists it, serves it and takes its message',
      () =>
        withHostSession({}, ({ spec, handle }) =>
          Effect.gen(function* () {
            const sideChats = handle.sideChats;
            if (sideChats === null) return yield* Effect.die(new Error('no side chats'));
            expect(yield* sideChats.list).toEqual([]);

            yield* handle.dispatch(sideChatFork(spec, '1'));
            const sideChatId = ThreadId.make(`${spec.sessionId}-side-1`);
            const listed = yield* sideChats.list;
            expect(listed).toEqual([
              { threadId: sideChatId, title: 'Side chat', createdAt: expect.any(String) },
            ]);
            // The list a client follows says it too.
            const followed = yield* sideChats.changes.pipe(
              Stream.filter((chats) => chats.length > 0),
              Stream.runHead,
              Effect.timeout(Duration.seconds(10)),
            );
            expect(Option.getOrUndefined(followed)).toEqual(listed);
            expect(yield* sideChats.has(sideChatId)).toBe(true);

            // Read as the session's own thread is: a fork of it, on its instance and in its mode.
            const readable = yield* sideChats.readable(sideChatId);
            const forked = readable?.snapshot().thread;
            expect(forked?.lineage).toMatchObject({
              parentThreadId: spec.sessionId,
              sideChat: true,
            });
            expect(forked?.providerInstanceId).toBe(handle.snapshot().thread.providerInstanceId);
            expect(forked?.runtimeMode).toBe(handle.snapshot().thread.runtimeMode);

            // A message goes to the side chat, never to the session's thread.
            yield* handle.dispatch({
              type: 'message.dispatch',
              createdBy: 'user',
              creationSource: 'web',
              commandId: CommandId.make(`command:${spec.sessionId}:side-message`),
              threadId: sideChatId,
              messageId: MessageId.make(`message:${spec.sessionId}:side-message`),
              text: 'Which file holds the parser?',
              attachments: [],
              dispatchMode: { type: 'start_immediately' },
            });
            const after = yield* sideChats.readable(sideChatId);
            expect(after?.snapshot().messages.map((message) => message.text)).toEqual([
              'Which file holds the parser?',
            ]);
            expect(handle.snapshot().messages).toEqual([]);

            // Its queue is its own: Send now is checked against the side chat's runs, not the session's.
            const sideRun = after?.snapshot().runs[0];
            if (sideRun === undefined) return yield* Effect.die(new Error('no side run'));
            const queuedId = `message:${spec.sessionId}:side-queued`;
            yield* handle.dispatch({
              type: 'message.dispatch',
              createdBy: 'user',
              creationSource: 'web',
              commandId: CommandId.make(`command:${spec.sessionId}:side-queued`),
              threadId: sideChatId,
              messageId: MessageId.make(queuedId),
              text: 'The tokenizer too',
              attachments: [],
              dispatchMode: { type: 'queue_after_active' },
            });
            const queuedSide = runOf(
              (yield* sideChats.readable(sideChatId))?.snapshot() ?? handle.snapshot(),
              queuedId,
            );
            if (queuedSide === undefined) return yield* Effect.die(new Error('not queued'));
            yield* handle.dispatch({
              type: 'run.interrupt',
              commandId: CommandId.make(`command:${spec.sessionId}:side-stop`),
              threadId: sideChatId,
              runId: sideRun.id,
              holdQueue: true,
            });
            yield* Effect.gen(function* () {
              for (;;) {
                const runs = (yield* sideChats.readable(sideChatId))?.snapshot().runs ?? [];
                if (runs.find((run) => run.id === sideRun.id)?.status === 'interrupted') return;
                yield* Effect.sleep(Duration.millis(20));
              }
            }).pipe(Effect.timeout(Duration.seconds(10)));
            const promoted = yield* handle
              .dispatch({
                type: 'queued-message.promote-to-steer',
                commandId: CommandId.make(`command:${spec.sessionId}:side-promote`),
                threadId: sideChatId,
                queuedRunId: queuedSide.id,
                targetRunId: sideRun.id,
              })
              .pipe(Effect.flip);
            expect(promoted).toBeInstanceOf(ThreadRuntime.NotTheTurnUnderWay);

            // A side chat that got a message stays: t3 deletes only an unused one.
            yield* handle.dispatch({
              type: 'thread.delete',
              commandId: CommandId.make(`command:${spec.sessionId}:delete-used`),
              threadId: sideChatId,
              onlyIfUnused: true,
            });
            expect(yield* sideChats.has(sideChatId)).toBe(true);
          }),
        ),
      REPLAY_TIMEOUT_MS,
    );

    it(
      'refuses every fork but a side chat of the session’s own thread, before the orchestrator sees it',
      () =>
        withHostSession({}, ({ spec, handle }) =>
          Effect.gen(function* () {
            const before = handle.snapshotSequence();
            const refusals = [
              yield* refusalOf(handle.dispatch(sideChatFork(spec, 'plain', { sideChat: false }))),
              yield* refusalOf(
                handle.dispatch(
                  sideChatFork(spec, 'other', { sourceThreadId: ThreadId.make('session-other') }),
                ),
              ),
              yield* refusalOf(
                handle.dispatch(
                  sideChatFork(spec, 'checkpoint', {
                    sourcePoint: { type: 'checkpoint', checkpointId: CheckpointId.make('c-1') },
                  }),
                ),
              ),
              yield* refusalOf(
                handle.dispatch(
                  sideChatFork(spec, 'host-id', {
                    targetThreadId: ThreadId.make('consola-host:thread:taken'),
                  }),
                ),
              ),
            ];
            for (const refusal of refusals) {
              expect(refusal).toBeInstanceOf(ThreadRuntime.SideChatRefused);
            }
            expect(
              yield* refusalOf(
                handle.dispatch(
                  sideChatFork(spec, 'command-id', {
                    commandId: CommandId.make('consola-host:command:taken'),
                  }),
                ),
              ),
            ).toBeInstanceOf(ThreadRuntime.HostIdRefused);
            expect(yield* handle.sideChats?.list ?? Effect.succeed(null)).toEqual([]);
            expect(handle.snapshotSequence()).toBe(before);
          }),
        ),
      REPLAY_TIMEOUT_MS,
    );

    it(
      'deletes an unused side chat of the session, and nothing else: not its own thread, a used one or another thread',
      () =>
        withHostSession({}, ({ spec, handle }) =>
          Effect.gen(function* () {
            const sideChats = handle.sideChats;
            if (sideChats === null) return yield* Effect.die(new Error('no side chats'));
            const deleting = (threadId: string, key: string, onlyIfUnused = true) =>
              handle.dispatch({
                type: 'thread.delete',
                commandId: CommandId.make(`command:${spec.sessionId}:delete-${key}`),
                threadId: ThreadId.make(threadId),
                onlyIfUnused,
              });
            yield* handle.dispatch(sideChatFork(spec, '1'));
            yield* handle.dispatch(sideChatFork(spec, '2'));
            const first = `${spec.sessionId}-side-1`;
            const second = `${spec.sessionId}-side-2`;

            // The session's own thread, never; a delete that is not `onlyIfUnused`, never.
            expect(yield* refusalOf(deleting(spec.sessionId, 'own'))).toBeInstanceOf(
              ThreadRuntime.SideChatRefused,
            );
            expect(yield* refusalOf(deleting(second, 'whole', false))).toBeInstanceOf(
              ThreadRuntime.SideChatRefused,
            );
            // A thread that is no side chat of the session is not served at all.
            expect(yield* refusalOf(deleting('session-other', 'other'))).toBeInstanceOf(
              ThreadRuntime.ThreadNotServed,
            );

            // An unused one goes, and with it every command to it.
            yield* deleting(first, 'unused');
            expect((yield* sideChats.list).map((chat) => chat.threadId)).toEqual([second]);
            expect(yield* sideChats.has(ThreadId.make(first))).toBe(false);
            expect(yield* sideChats.readable(ThreadId.make(first))).toBeUndefined();
            expect(
              yield* refusalOf(
                handle.dispatch({
                  type: 'message.dispatch',
                  createdBy: 'user',
                  creationSource: 'web',
                  commandId: CommandId.make(`command:${spec.sessionId}:to-deleted`),
                  threadId: ThreadId.make(first),
                  messageId: MessageId.make(`message:${spec.sessionId}:to-deleted`),
                  text: 'Still there?',
                  attachments: [],
                  dispatchMode: { type: 'start_immediately' },
                }),
              ),
            ).toBeInstanceOf(ThreadRuntime.ThreadNotServed);
          }),
        ),
      REPLAY_TIMEOUT_MS,
    );

    it(
      'offers no side chat in a session a program added threads to (an agent run’s): no fork, and no write to another thread',
      () =>
        withState((stateDir) =>
          Effect.gen(function* () {
            const spec = sessionSpec('host', stateDir);
            const { handle } = yield* (yield* ThreadRuntime.ThreadRuntime).openWith(spec, {
              open: () => Effect.succeed(NO_CHILDREN),
            });
            expect(handle.sideChats).toBeNull();
            expect(yield* refusalOf(handle.dispatch(sideChatFork(spec, '1')))).toBeInstanceOf(
              ThreadRuntime.NotOfferedError,
            );
            expect(
              yield* refusalOf(
                handle.dispatch({
                  type: 'message.dispatch',
                  createdBy: 'user',
                  creationSource: 'web',
                  commandId: CommandId.make(`command:${spec.sessionId}:to-child`),
                  threadId: ThreadId.make(`${spec.sessionId}-agent-1`),
                  messageId: MessageId.make(`message:${spec.sessionId}:to-child`),
                  text: 'Stop that.',
                  attachments: [],
                  dispatchMode: { type: 'start_immediately' },
                }),
              ),
            ).toBeInstanceOf(ThreadRuntime.ThreadNotServed);
          }).pipe(Effect.scoped, Effect.provide(ThreadRuntime.layer({ stateDir }))),
        ).pipe(Effect.runPromise),
      REPLAY_TIMEOUT_MS,
    );

    it(
      'refuses thread.runtime-mode.set on the session host, an agent run’s full access included, before the orchestrator sees it',
      () =>
        withState(
          (stateDir) =>
            Effect.gen(function* () {
              const runtime = yield* ThreadRuntime.ThreadRuntime;
              const person = sessionSpec('host', stateDir);
              const { handle: own } = yield* runtime.openWith(person, ThreadRuntime.NOTHING_ADDED);
              // An agent run's addition opens its thread in full access (`AGENT_RUN_RUNTIME_MODE`).
              const run = { ...sessionSpec('host', stateDir), sessionId: 'session-agent-run' };
              const { handle: agentRun } = yield* runtime.openWith(run, {
                runtimeMode: 'full-access',
                open: () => Effect.succeed(null),
              });
              expect(own.snapshot().thread.runtimeMode).toBe('approval-required');
              expect(agentRun.snapshot().thread.runtimeMode).toBe('full-access');
              for (const [spec, handle, to] of [
                [person, own, 'full-access'],
                [run, agentRun, 'approval-required'],
              ] as const) {
                const before = handle.snapshotSequence();
                const exit = yield* handle
                  .dispatch({
                    type: 'thread.runtime-mode.set',
                    commandId: CommandId.make(`command:${spec.sessionId}:mode`),
                    threadId: ThreadId.make(spec.sessionId),
                    runtimeMode: to,
                  })
                  .pipe(Effect.exit);
                const error = Exit.isFailure(exit) ? Exit.findErrorOption(exit) : Option.none();
                expect(Option.getOrUndefined(error)).toBeInstanceOf(ThreadRuntime.NotOfferedError);
                expect(handle.snapshotSequence()).toBe(before);
              }
              expect(agentRun.snapshot().thread.runtimeMode).toBe('full-access');
            }).pipe(Effect.scoped, Effect.provide(ThreadRuntime.layer({ stateDir }))),
          {},
        ).pipe(Effect.runPromise),
      REPLAY_TIMEOUT_MS,
    );

    it(
      'takes an uploaded image into a message as the host stored it, and its record keeps it; refuses one it never stored',
      () =>
        withHostSession({}, ({ spec, handle }) =>
          Effect.gen(function* () {
            const threadId = ThreadId.make(spec.sessionId);
            const modelSelection = handle.snapshot().thread.modelSelection;
            const bytes = new Uint8Array(600);
            bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
            const upload = {
              threadId,
              uploadId: '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
              type: 'image',
              name: 'catalog-portal.png',
              mimeType: 'image/png',
              sizeBytes: bytes.length,
            } as const;
            const stored = yield* handle.attachments.receive({ ...upload, offset: 0, data: bytes });
            if (stored.status !== 'stored') throw new Error('not stored');

            // One the host never stored is refused before the orchestrator sees it.
            const before = handle.snapshotSequence();
            const refused = yield* handle
              .dispatch({
                ...sendMessage(spec, 'Look at this.', modelSelection),
                attachments: [{ ...stored.attachment, id: `${spec.sessionId}-elsewhere` }],
              } as OrchestrationV2Command)
              .pipe(Effect.exit);
            const error = Exit.isFailure(refused) ? Exit.findErrorOption(refused) : Option.none();
            expect(Option.getOrUndefined(error)).toBeInstanceOf(ThreadRuntime.AttachmentRefused);
            expect(handle.snapshotSequence()).toBe(before);

            yield* handle
              .dispatch({
                ...sendMessage(spec, 'Look at this.', modelSelection),
                attachments: [stored.attachment],
              } as OrchestrationV2Command)
              .pipe(Effect.forkScoped);
            const sentMessage = (projection: ReturnType<typeof handle.snapshot>) =>
              projection.turnItems.find((item) => item.type === 'user_message');
            const projection = yield* waitForSnapshot(
              handle,
              (current) => sentMessage(current) !== undefined,
              Duration.seconds(10),
            );
            const item = sentMessage(projection);
            expect(item?.type === 'user_message' && item.attachments).toEqual([stored.attachment]);

            // The ended session's record names the attachment as the message carried it.
            const fromRecord = yield* storedProjection(
              handle,
              spec.sessionId,
              handle.snapshotSequence(),
            );
            const kept = fromRecord?.turnItems.find((turn) => turn.type === 'user_message');
            expect(kept?.type === 'user_message' && kept.attachments).toEqual([stored.attachment]);
          }),
        ),
      REPLAY_TIMEOUT_MS,
    );

    // Review Focus 1: a missing CLI ends in the thread as a failure, never as a spinner, and says
    // in words that Claude Code is not there (42.34, CON-202).
    it.each([
      [
        'a binary path that does not exist',
        {
          providerInstances: {
            claudeAgent: {
              driver: 'claudeAgent',
              config: { binaryPath: '/nonexistent/sprocket/bin/claude' },
            },
          },
        },
        false,
        'Claude Code is not installed at /nonexistent/sprocket/bin/claude.',
      ],
      [
        'no claude on the PATH',
        {},
        true,
        'Claude Code is not installed on the PATH (no `claude` there).',
      ],
    ] as const)(
      'missing CLI (%s): the run fails with an error item within 5 s',
      (_case, settings, noClaudeOnPath, words) => {
        if (noClaudeOnPath) machine.withoutCli('claude');
        return withHostSession(settings, ({ spec, handle }) =>
          Effect.gen(function* () {
            const modelSelection = handle.snapshot().thread.modelSelection;
            yield* handle
              .dispatch(sendMessage(spec, 'Say hello to Acme.', modelSelection))
              .pipe(Effect.forkScoped);
            const projection = yield* waitForSnapshot(
              handle,
              (current) =>
                statuses(current).includes('failed') &&
                current.turnItems.some((item) => item.type === 'error'),
              Duration.seconds(5),
            );

            expect(statuses(projection)).toEqual(['failed']);
            // The adapter's own words for a CLI that is not there, not some other failure.
            const error = projection.turnItems.find((item) => item.type === 'error');
            expect(error?.type === 'error' && error.failure.message).toBe(
              `${words} Install Claude Code, or set this harness's binary path to your \`claude\`, then send the message again.`,
            );
            // No `claude` ran at all: neither the fake nor the developer's own.
            expect(machine.calls().filter((call) => call.cli === 'claude')).toEqual([]);
          }),
        );
      },
      REPLAY_TIMEOUT_MS,
    );
  });
});

/** One record that two sessions share, as the machine host's sessions do. */
describe('a session on a record that others share', () => {
  type OrchestratorShape = Orchestrator.OrchestratorV2['Service'];

  /** What a test changes of the orchestrator a session is opened on. */
  type Changed = (orchestrator: OrchestratorShape) => Partial<OrchestratorShape>;

  type SharedRecord = {
    readonly threadId: ThreadId;
    /** The other session's thread. */
    readonly other: ThreadId;
    /** The orchestrator itself: what is dispatched here reaches the session as stored events only. */
    readonly orchestrator: OrchestratorShape;
    /**
     * Makes everything the other session stored unreadable, all of it later than the session's own
     * last event: only a reader that goes through it finds out, and fails on it.
     */
    readonly spoilOther: Effect.Effect<void>;
    readonly open: (
      changed?: Changed,
    ) => Effect.Effect<ThreadRuntime.ThreadHandle, ThreadRuntime.ThreadRuntimeError, Scope.Scope>;
  };

  const withSharedRecord = <A, E>(
    body: (record: SharedRecord) => Effect.Effect<A, E, Scope.Scope>,
  ) =>
    withState((stateDir) =>
      Effect.gen(function* () {
        const context = yield* ThreadRuntime.buildComposition(
          layerComposition({
            stateDir,
            instances: { harness: 'claude' },
            record: 'memory',
            ports: 'none',
          }),
          (cause) =>
            new ThreadRuntime.ThreadRuntimeError({
              sessionId: 'session-sprocket-quiet',
              operation: 'open',
              cause,
            }),
        );
        const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
        const open = (spec: SessionSpec, changed: Changed = () => ({})) =>
          ThreadRuntime.openSessionIn(
            Context.add(context, Orchestrator.OrchestratorV2, {
              ...orchestrator,
              ...changed(orchestrator),
            }),
            spec,
            ThreadRuntime.NOTHING_ADDED,
            {
              runtimeMode: ThreadRuntime.HOST_RUNTIME_MODE,
              commands: OFFERED_COMMANDS,
              textModel: 'none',
              stop: 'commands',
              running: 'none',
            },
          ).pipe(Effect.map(({ handle }) => handle));

        const spec = sessionSpec('quiet', stateDir);
        const busy = sessionSpec('busy', stateDir);
        yield* Effect.scoped(open(spec));
        yield* Effect.scoped(open(busy));
        const other = ThreadId.make(busy.sessionId);
        const sql = Context.get(context, SqlClient.SqlClient);
        return yield* body({
          threadId: ThreadId.make(spec.sessionId),
          other,
          orchestrator,
          spoilOther: sql`
            UPDATE orchestration_events SET payload_json = '{}' WHERE stream_id = ${other}
          `.pipe(Effect.orDie, Effect.asVoid),
          open: (changed) => open(spec, changed),
        });
      }).pipe(Effect.scoped),
    ).pipe(Effect.runPromise);

  const renamed = (threadId: ThreadId, title: string): OrchestrationV2Command => ({
    type: 'thread.metadata.update',
    commandId: CommandId.make(`command:${threadId}:rename:${title}`),
    threadId,
    title,
  });

  const forked = (sourceThreadId: ThreadId, targetThreadId: ThreadId): OrchestrationV2Command => ({
    type: 'thread.fork',
    createdBy: 'user',
    creationSource: 'web',
    commandId: CommandId.make(`command:${targetThreadId}:fork`),
    sourceThreadId,
    targetThreadId,
    sourcePoint: { type: 'latest_stable' },
    title: 'Side chat',
    sideChat: true,
  });

  const until = (done: () => boolean) =>
    Effect.gen(function* () {
      while (!done()) yield* Effect.sleep(Duration.millis(5));
    }).pipe(Effect.timeout(Duration.seconds(10)));

  /** Waits until the followed list of side chats has exactly these titles. */
  const sideChatsTitled = (handle: ThreadRuntime.ThreadHandle, titles: readonly string[]) =>
    (handle.sideChats?.changes ?? Stream.empty).pipe(
      Stream.map((chats) => chats.map((chat) => chat.title)),
      Stream.filter((listed) => listed.join() === titles.join()),
      Stream.runHead,
      Effect.timeout(Duration.seconds(10)),
    );

  it(
    'opens without reading what other sessions stored, and follows its own thread and side chats',
    () =>
      withSharedRecord(({ threadId, orchestrator, spoilOther, open }) =>
        Effect.gen(function* () {
          yield* spoilOther;
          const handle = yield* open();
          yield* Effect.gen(function* () {
            yield* orchestrator.dispatch(renamed(threadId, 'Fix the parser'));
            yield* waitForSnapshot(handle, ({ thread }) => thread.title === 'Fix the parser');

            const sideChat = ThreadId.make(`${threadId}-side-1`);
            yield* orchestrator.dispatch(forked(threadId, sideChat));
            yield* sideChatsTitled(handle, ['Side chat']);
            yield* orchestrator.dispatch(renamed(sideChat, 'Where is the lexer?'));
            yield* sideChatsTitled(handle, ['Where is the lexer?']);
            yield* orchestrator.dispatch({
              type: 'thread.delete',
              commandId: CommandId.make(`command:${sideChat}:delete`),
              threadId: sideChat,
            });
            yield* sideChatsTitled(handle, []);
          }).pipe(Effect.raceFirst(handle.ended));
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'counts another thread’s event as activity, and reads its own thread again only for its own',
    () =>
      withSharedRecord(({ threadId, other, orchestrator, open }) =>
        Effect.gen(function* () {
          const reads: ThreadId[] = [];
          const handle = yield* open(({ getThreadSnapshot }) => ({
            getThreadSnapshot: (id) =>
              Effect.suspend(() => {
                reads.push(id);
                return getThreadSnapshot(id);
              }),
          }));
          expect(reads).toEqual([threadId]);

          // A session host's side chats and subagents work on other threads than the session's: it
          // is not idle while they do (`session/core/idle.ts`).
          const quietSince = handle.lastActivityMs();
          yield* Effect.sleep(Duration.millis(20));
          yield* orchestrator.dispatch(renamed(other, 'Read the logs'));
          yield* until(() => handle.lastActivityMs() > quietSince);
          expect(reads).toEqual([threadId]);

          yield* orchestrator.dispatch(renamed(threadId, 'Fix the parser'));
          yield* waitForSnapshot(handle, ({ thread }) => thread.title === 'Fix the parser');
          expect(reads.length).toBeGreaterThan(1);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'reads its own thread again for a subagent’s provider thread, which it holds and the subagent’s stores',
    () =>
      withSharedRecord(({ other: subagent, open }) =>
        Effect.gen(function* () {
          // Kept for a follower that subscribes a moment later.
          const live = yield* PubSub.unbounded<OrchestrationV2StoredEvent>({ replay: 2 });
          const store = (type: OrchestrationV2StoredEvent['event']['type']) =>
            PubSub.publish(live, {
              sequence: Number.MAX_SAFE_INTEGER,
              commandId: null,
              event: { type, threadId: subagent },
            } as unknown as OrchestrationV2StoredEvent);
          let reads = 0;
          const handle = yield* open(({ getThreadSnapshot, streamStoredEvents }) => ({
            getThreadSnapshot: (id) =>
              getThreadSnapshot(id).pipe(
                Effect.map((read) => {
                  reads += 1;
                  const subagents = [
                    { childThreadId: subagent },
                  ] as unknown as OrchestrationV2ThreadProjection['subagents'];
                  return { ...read, projection: { ...read.projection, subagents } };
                }),
              ),
            streamStoredEvents: (afterSequence) =>
              Stream.merge(streamStoredEvents(afterSequence), Stream.fromPubSub(live)),
          }));

          const quietSince = handle.lastActivityMs();
          yield* Effect.sleep(Duration.millis(20));
          yield* store('turn-item.updated');
          yield* until(() => handle.lastActivityMs() > quietSince);
          expect(reads).toBe(1);
          yield* store('provider-thread.updated');
          yield* until(() => reads === 2);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'misses nothing stored while it opens: between its reads and what it follows',
    () =>
      withSharedRecord(({ threadId, orchestrator, open }) =>
        Effect.gen(function* () {
          const during = (command: OrchestrationV2Command) =>
            orchestrator.dispatch(command).pipe(Effect.orDie);
          let snapshotRead = false;
          let sideChatsRead = false;
          const handle = yield* open(({ getThreadSnapshot, getThreadRecords }) => ({
            getThreadSnapshot: (id) =>
              getThreadSnapshot(id).pipe(
                Effect.tap(() => {
                  if (snapshotRead) return Effect.void;
                  snapshotRead = true;
                  return during(renamed(threadId, 'Fix the parser'));
                }),
              ),
            getThreadRecords: (id, fields, filter) =>
              getThreadRecords(id, fields, filter).pipe(
                Effect.tap(() => {
                  if (sideChatsRead) return Effect.void;
                  sideChatsRead = true;
                  return during(forked(threadId, ThreadId.make(`${threadId}-side-1`)));
                }),
              ),
          }));
          expect([snapshotRead, sideChatsRead]).toEqual([true, true]);
          yield* waitForSnapshot(handle, ({ thread }) => thread.title === 'Fix the parser');
          yield* sideChatsTitled(handle, ['Side chat']);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );
});
