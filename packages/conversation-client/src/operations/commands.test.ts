import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import type {
  OrchestrationV2Command,
  OrchestrationV2ThreadProjection,
} from '@consola/conversation';
import { describe, expect, it } from '@effect/vitest';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as TestClock from 'effect/testing/TestClock';
import * as RpcClientError from 'effect/rpc/RpcClientError';

import { AVAILABLE_CONNECTION_STATE, HostConnectionTarget } from '../connection/model.ts';
import type { PreparedConnection, SupervisorConnectionState } from '../connection/model.ts';
import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import type { WsRpcProtocolClient } from '../rpc/protocol.ts';
import type { RpcSession } from '../rpc/session.ts';
import { v2Now, v2Projection, v2ThreadId } from '../state/orchestrationV2TestFixtures.ts';
import {
  cancelQueuedRun,
  composerCommand,
  dismissThreadUserInput,
  editQueuedRun,
  interruptThreadTurn,
  promoteQueuedRun,
  respondToThreadApproval,
  respondToThreadUserInput,
  resumeThreadQueue,
  retryWorkspacePreparation,
  revertThreadCheckpoint,
  setThreadInteractionMode,
  setThreadRuntimeMode,
  startThreadTurn,
  stopThreadSession,
} from './commands.ts';
import type { ComposerCommand } from './commands.ts';

const threadId = ThreadId.make('session-sprocket');
const connected: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  phase: 'connected',
};

const lostSocket = () =>
  new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({ message: 'socket closed', cause: null }),
  });

/** A session whose `dispatchCommand` answers with `answer`, recording each command it is sent. */
const sessionAnswering = (
  sent: OrchestrationV2Command[],
  answer: (
    command: OrchestrationV2Command,
  ) => Effect.Effect<{ sequence: number }, RpcClientError.RpcClientError | { _tag: string }>,
): RpcSession =>
  ({
    client: {
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
        Effect.suspend(() => {
          sent.push(command);
          return answer(command);
        }),
    },
  }) as unknown as RpcSession;

const supervisorOf = Effect.fn('test.supervisorOf')(function* (first: RpcSession) {
  const session = yield* SubscriptionRef.make(Option.some(first));
  const state = yield* SubscriptionRef.make(connected);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new HostConnectionTarget({
      environmentId: EnvironmentId.make('session-sprocket'),
      label: "Sprocket's host",
    }),
    state,
    session,
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  return { supervisor, session, state };
});

const message = {
  threadId,
  message: {
    messageId: MessageId.make('message:session-sprocket:1'),
    role: 'user' as const,
    text: 'Say hello to catalog-portal.',
    attachments: [],
  },
};

describe('startThreadTurn', () => {
  it.effect(
    'resends a message lost with its socket on the next session, by the same commandId',
    () =>
      Effect.gen(function* () {
        const sent: OrchestrationV2Command[] = [];
        const first = sessionAnswering(sent, () => Effect.fail(lostSocket()));
        const second = sessionAnswering(sent, () => Effect.succeed({ sequence: 7 }));
        const { supervisor, session } = yield* supervisorOf(first);

        const sending = yield* startThreadTurn(message).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
        // The first socket is lost; the supervisor brings up the next session.
        yield* Effect.yieldNow;
        yield* SubscriptionRef.set(session, Option.some(second));

        expect(yield* Fiber.join(sending)).toEqual({ sequence: 7 });
        expect(sent).toHaveLength(2);
        expect(sent[0]?.type).toBe('message.dispatch');
        expect(sent[1]?.commandId).toBe(sent[0]?.commandId);
        expect(sent[1]).toEqual(sent[0]);
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect('names the commandId it is given', () =>
    Effect.gen(function* () {
      const sent: OrchestrationV2Command[] = [];
      const { supervisor } = yield* supervisorOf(
        sessionAnswering(sent, () => Effect.succeed({ sequence: 1 })),
      );
      yield* startThreadTurn({
        ...message,
        commandId: 'command:sprocket:1' as OrchestrationV2Command['commandId'],
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
      expect(sent.map((command) => command.commandId)).toEqual(['command:sprocket:1']);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect('does not resend once the supervisor stops trying', () =>
    Effect.gen(function* () {
      const sent: OrchestrationV2Command[] = [];
      const { supervisor, state } = yield* supervisorOf(
        sessionAnswering(sent, () => Effect.fail(lostSocket())),
      );
      const sending = yield* startThreadTurn(message).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      const blocked: SupervisorConnectionState = { ...connected, phase: 'blocked' };
      yield* SubscriptionRef.set(state, blocked);

      const exit = yield* Fiber.await(sending);
      expect(exit._tag).toBe('Failure');
      expect(sent).toHaveLength(1);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect(
    'sends a first message that asks for a worktree as a deferred start, whatever its mode',
    () =>
      Effect.gen(function* () {
        const sent: OrchestrationV2Command[] = [];
        const { supervisor } = yield* supervisorOf(
          sessionAnswering(sent, () => Effect.succeed({ sequence: 1 })),
        );
        const workspace = { type: 'worktree', baseRef: 'main', startFromOrigin: true } as const;
        for (const dispatchMode of [undefined, 'auto', 'start', 'steer'] as const) {
          yield* startThreadTurn(
            dispatchMode === undefined
              ? { ...message, workspace }
              : { ...message, dispatchMode, workspace },
          ).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        }
        yield* startThreadTurn({
          ...message,
          workspace: {
            type: 'existing_worktree',
            worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
          },
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

        expect(sent).toHaveLength(5);
        for (const command of sent.slice(0, 4)) {
          expect(command).toMatchObject({
            type: 'message.dispatch',
            dispatchMode: { type: 'defer_start', workspaceStrategy: workspace },
          });
          // An intent would turn the deferred start into an immediate one on an idle thread.
          expect(command).not.toHaveProperty('deliveryIntent');
        }
        expect(sent[4]).toMatchObject({
          dispatchMode: {
            type: 'defer_start',
            workspaceStrategy: {
              type: 'existing_worktree',
              worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
            },
          },
        });
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect('sends a message with no worktree as it did', () =>
    Effect.gen(function* () {
      const sent: OrchestrationV2Command[] = [];
      const { supervisor } = yield* supervisorOf(
        sessionAnswering(sent, () => Effect.succeed({ sequence: 1 })),
      );
      yield* startThreadTurn(message).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(sent[0]).toMatchObject({
        deliveryIntent: 'auto',
        dispatchMode: { type: 'start_immediately' },
      });
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect('does not resend a command the host refused', () =>
    Effect.gen(function* () {
      const sent: OrchestrationV2Command[] = [];
      const { supervisor } = yield* supervisorOf(
        sessionAnswering(sent, () => Effect.fail({ _tag: 'OrchestrationV2DispatchError' })),
      );
      const exit = yield* startThreadTurn(message).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.exit,
      );
      expect(exit._tag).toBe('Failure');
      expect(sent).toHaveLength(1);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );
});

/*
 * t3's `client-runtime` `operations/commands.test.ts`, for the thread's commands the fork keeps.
 * A command that reads the thread first takes the projection the client follows, so those cases
 * hand theirs in, and the host's client answers `dispatchCommand` alone: a command that asked it
 * for a projection (`getThreadProjection`) would die on a method that is not there. Left behind
 * with what they test: the first message's thread launch, a Stop that ends pull request watches
 * or stops the whole thread (`thread.stop`), and an app-owned subagent's child thread.
 */

const layerTestRandom = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size)),
);

class Refused extends Schema.TaggedError<Refused>()('Refused', {}) {}

const TARGET = new HostConnectionTarget({
  environmentId: EnvironmentId.make('session-sprocket'),
  label: "Sprocket's host",
});

const CONNECTED_STATE: SupervisorConnectionState = connected;

const makeSupervisor = Effect.fn('TestEnvironmentCommands.makeSupervisor')(function* (input: {
  readonly commands: OrchestrationV2Command[];
}) {
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        input.commands.push(command);
        return { sequence: input.commands.length };
      }),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession = {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: () => Effect.never as never,
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(CONNECTED_STATE),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor['Service']);
});

const checkpointOf = (
  id: string,
  status: 'ready' | 'missing' | 'error' | 'stale',
): OrchestrationV2ThreadProjection['checkpoints'][number] => ({
  id: CheckpointId.make(id),
  threadId: v2ThreadId,
  scopeId: CheckpointScopeId.make('checkpoint-scope-root'),
  runId: null,
  nodeId: NodeId.make('node-run-1'),
  parentCheckpointId: null,
  ordinalWithinScope: 0,
  appRunOrdinal: null,
  ref: CheckpointRef.make(`refs/t3/${id}`),
  status,
  files: [],
  capturedAt: v2Now,
});

describe('V2 environment commands', () => {
  it.effect('distinguishes sending a selected queued message from resuming queue order', () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const threadId = ThreadId.make('thread-1');
      yield* resumeThreadQueue({
        commandId: CommandId.make('send-selected'),
        threadId,
        runId: RunId.make('selected'),
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
      yield* resumeThreadQueue({
        commandId: CommandId.make('resume-queue'),
        threadId,
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(commands).toEqual([
        { type: 'queued-run.start', commandId: 'send-selected', threadId, runId: 'selected' },
        { type: 'queue.resume', commandId: 'resume-queue', threadId },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  // t3 checks this on `archiveThread`, which the fork left with the sidebar; the thread's own
  // commands (its modes, approvals, user input and queue) keep a caller's id the same way.
  it.effect('preserves caller command ids for idempotent V2 commands', () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const threadId = ThreadId.make('thread-1');
      const requestId = RuntimeRequestId.make('request-1');
      const runId = RunId.make('queued');

      yield* Effect.all([
        setThreadRuntimeMode({
          commandId: CommandId.make('runtime-mode'),
          threadId,
          runtimeMode: 'full-access',
        }),
        setThreadInteractionMode({
          commandId: CommandId.make('interaction-mode'),
          threadId,
          interactionMode: 'default',
        }),
        respondToThreadApproval({
          commandId: CommandId.make('approval'),
          threadId,
          requestId,
          decision: 'accept',
          feedback: 'Only in catalog-portal.',
        }),
        respondToThreadUserInput({
          commandId: CommandId.make('user-input'),
          threadId,
          requestId,
          answers: { branch: 'main' },
        }),
        dismissThreadUserInput({ commandId: CommandId.make('dismiss'), threadId, requestId }),
        cancelQueuedRun({ commandId: CommandId.make('cancel'), threadId, runId }),
        retryWorkspacePreparation({ commandId: CommandId.make('retry'), threadId, runId }),
        editQueuedRun({ commandId: CommandId.make('edit'), threadId, runId, text: 'Edited' }),
      ]).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(commands).toEqual([
        {
          type: 'thread.runtime-mode.set',
          commandId: 'runtime-mode',
          threadId,
          runtimeMode: 'full-access',
        },
        {
          type: 'thread.interaction-mode.set',
          commandId: 'interaction-mode',
          threadId,
          interactionMode: 'default',
        },
        {
          type: 'runtime-request.respond',
          commandId: 'approval',
          threadId,
          requestId,
          decision: 'accept',
          feedback: 'Only in catalog-portal.',
        },
        {
          type: 'runtime-request.respond',
          commandId: 'user-input',
          threadId,
          requestId,
          answers: { branch: 'main' },
        },
        { type: 'thread.user-input.dismiss', commandId: 'dismiss', threadId, requestId },
        { type: 'queued-run.cancel', commandId: 'cancel', threadId, runId },
        { type: 'prepared-run.retry', commandId: 'retry', threadId, runId },
        { type: 'queued-run.edit', commandId: 'edit', threadId, runId, text: 'Edited' },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  // t3 resolves a run ordinal to its checkpoint from a projection it fetches; the fork is handed
  // the checkpoint's id and scope with the projection it follows, and keeps t3's check of it.
  it.effect('rolls back a checkpoint the projection holds, and refuses one it cannot restore', () =>
    Effect.gen(function* () {
      const projection: OrchestrationV2ThreadProjection = {
        ...v2Projection,
        checkpoints: [
          checkpointOf('checkpoint-ready', 'ready'),
          checkpointOf('checkpoint-missing', 'missing'),
          checkpointOf('checkpoint-stale', 'stale'),
        ],
      };
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const revert = (checkpointId: string, restoreFiles?: boolean) =>
        revertThreadCheckpoint({
          commandId: CommandId.make(`rollback-${checkpointId}`),
          threadId: v2ThreadId,
          projection,
          checkpointId,
          scopeId: 'checkpoint-scope-root',
          ...(restoreFiles === undefined ? {} : { restoreFiles }),
        }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.exit,
        );

      expect(Exit.isSuccess(yield* revert('checkpoint-ready'))).toBe(true);
      // A missing snapshot still rewinds the conversation, without its files.
      expect(Exit.isSuccess(yield* revert('checkpoint-missing', false))).toBe(true);
      const refusals = [
        yield* revert('checkpoint-missing'),
        yield* revert('checkpoint-stale', false),
        yield* revert('checkpoint-elsewhere'),
      ];

      expect(commands).toEqual([
        {
          type: 'checkpoint.rollback',
          commandId: 'rollback-checkpoint-ready',
          threadId: v2ThreadId,
          scopeId: 'checkpoint-scope-root',
          checkpointId: 'checkpoint-ready',
        },
        {
          type: 'checkpoint.rollback',
          restoreFiles: false,
          commandId: 'rollback-checkpoint-missing',
          threadId: v2ThreadId,
          scopeId: 'checkpoint-scope-root',
          checkpointId: 'checkpoint-missing',
        },
      ]);
      expect(
        refusals.map((exit) =>
          Exit.isFailure(exit) ? (Cause.squash(exit.cause) as { _tag: string })._tag : 'sent',
        ),
      ).toEqual([
        'OrchestrationV2CheckpointUnavailableError',
        'OrchestrationV2CheckpointUnavailableError',
        'OrchestrationV2CheckpointUnavailableError',
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect('sends title seed and delivery intent without fetching the full projection', () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      // The client answers `dispatchCommand` alone, so a projection fetch would die.
      const supervisor = yield* makeSupervisor({ commands });

      for (const [mode, expectedType] of [
        ['start', 'start_immediately'],
        ['queue', 'queue_after_active'],
        ['auto', 'start_immediately'],
        ['steer', 'start_immediately'],
        ['restart', 'start_immediately'],
      ] as const) {
        yield* startThreadTurn({
          commandId: CommandId.make(`command-${mode}`),
          threadId: v2ThreadId,
          message: {
            messageId: MessageId.make(`message-${mode}`),
            role: 'user',
            text: mode,
            attachments: [],
          },
          titleSeed: mode,
          dispatchMode: mode,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

        expect(commands.at(-1)).toMatchObject({
          type: 'message.dispatch',
          titleSeed: mode,
          dispatchMode: { type: expectedType },
          ...(mode === 'queue' || mode === 'start' ? {} : { deliveryIntent: mode }),
        });
      }
      expect(commands).toHaveLength(5);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    'sends fallback text only on empty manual continuations for servers without native resume',
    () =>
      Effect.gen(function* () {
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({ commands });
        const resumedRunId = RunId.make('run-interrupted');

        yield* startThreadTurn({
          commandId: CommandId.make('command-resume-empty'),
          threadId: v2ThreadId,
          manualContinuationOfRunId: resumedRunId,
          message: {
            messageId: MessageId.make('message-resume-empty'),
            role: 'user',
            text: '',
            attachments: [],
          },
          dispatchMode: 'start',
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

        yield* startThreadTurn({
          commandId: CommandId.make('command-resume-text'),
          threadId: v2ThreadId,
          manualContinuationOfRunId: resumedRunId,
          message: {
            messageId: MessageId.make('message-resume-text'),
            role: 'user',
            text: 'Keep going',
            attachments: [],
          },
          dispatchMode: 'start',
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

        yield* startThreadTurn({
          commandId: CommandId.make('command-start-empty'),
          threadId: v2ThreadId,
          message: {
            messageId: MessageId.make('message-start-empty'),
            role: 'user',
            text: '',
            attachments: [],
          },
          dispatchMode: 'start',
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

        expect(commands).toEqual([
          expect.objectContaining({
            type: 'message.dispatch',
            commandId: 'command-resume-empty',
            threadId: v2ThreadId,
            manualContinuationOfRunId: resumedRunId,
            text: 'Continue where you left off.',
            dispatchMode: { type: 'start_immediately' },
          }),
          expect.objectContaining({
            type: 'message.dispatch',
            commandId: 'command-resume-text',
            threadId: v2ThreadId,
            manualContinuationOfRunId: resumedRunId,
            text: 'Keep going',
            dispatchMode: { type: 'start_immediately' },
          }),
          expect.objectContaining({
            type: 'message.dispatch',
            commandId: 'command-start-empty',
            threadId: v2ThreadId,
            text: '',
            dispatchMode: { type: 'start_immediately' },
          }),
        ]);
      }).pipe(Effect.provide(layerTestRandom)),
  );

  // A dead socket reaches the caller as a protocol error, or as an interrupt when
  // the supervisor closes the session before the protocol reports the error.
  it.effect.each([
    [
      'protocol error',
      new RpcClientError.RpcClientError({
        reason: new RpcClientError.RpcClientDefect({
          message: 'socket closed',
          cause: new Error('socket closed'),
        }),
      }),
    ],
    ['session close', Effect.failCause(Cause.interrupt())],
  ] as const)('retries a message dispatch lost to a %s with the same command id', ([, loss]) =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const firstAttemptLost = yield* Deferred.make<void>();
      const lostClient = {
        ...healthySession.client,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.gen(function* () {
            commands.push(command);
            yield* SubscriptionRef.set(supervisor.session, Option.none());
            yield* Deferred.succeed(firstAttemptLost, undefined);
            return yield* loss;
          }),
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({ ...healthySession, client: lostClient }),
      );

      const sendFiber = yield* startThreadTurn({
        commandId: CommandId.make('command-lost-ack'),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make('message-lost-ack'),
          role: 'user',
          text: 'hello',
          attachments: [],
        },
      }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Deferred.await(firstAttemptLost);
      yield* SubscriptionRef.set(supervisor.session, Option.some(healthySession));
      const exit = yield* Fiber.await(sendFiber);

      expect(commands.map((command) => [command.type, command.commandId])).toEqual([
        ['message.dispatch', 'command-lost-ack'],
        ['message.dispatch', 'command-lost-ack'],
      ]);
      expect(Exit.isSuccess(exit)).toBe(true);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect('stops resending a message whose dispatch keeps losing the socket', () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const dyingClient: WsRpcProtocolClient = {
        ...healthySession.client,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.gen(function* () {
            commands.push(command);
            yield* SubscriptionRef.set(
              supervisor.session,
              Option.some({ ...healthySession, client: dyingClient }),
            );
            return yield* new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: 'socket closed',
                cause: new Error('socket closed'),
              }),
            });
          }),
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({ ...healthySession, client: dyingClient }),
      );

      const error = yield* startThreadTurn({
        commandId: CommandId.make('command-socket-killer'),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make('message-socket-killer'),
          role: 'user',
          text: 'hello',
          attachments: [],
        },
      }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.flip,
      );

      expect(commands.map((command) => command.commandId)).toEqual([
        'command-socket-killer',
        'command-socket-killer',
        'command-socket-killer',
      ]);
      expect(error._tag).toBe('RpcClientError');
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect('fails a message dispatch the host never answers on a live socket', () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const silentClient = {
        ...healthySession.client,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.sync(() => commands.push(command)).pipe(Effect.andThen(Effect.never)),
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({ ...healthySession, client: silentClient }),
      );

      const sendFiber = yield* startThreadTurn({
        commandId: CommandId.make('command-unanswered'),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make('message-unanswered'),
          role: 'user',
          text: 'hello',
          attachments: [],
        },
      }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.flip,
        Effect.forkChild,
      );
      yield* TestClock.adjust('1 minute');

      expect(sendFiber.pollUnsafe()).toBeDefined();
      expect((yield* Fiber.join(sendFiber))._tag).toBe('EnvironmentRpcUnavailableError');
      expect(commands.map((command) => command.commandId)).toEqual(['command-unanswered']);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect('holds a lost message through reconnect backoff until disconnect', () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const lostClient = {
        ...healthySession.client,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.gen(function* () {
            commands.push(command);
            yield* SubscriptionRef.set(supervisor.session, Option.none());
            return yield* new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: 'socket closed',
                cause: new Error('socket closed'),
              }),
            });
          }),
      } as unknown as WsRpcProtocolClient;
      const send = Effect.fn('TestEnvironmentCommands.send')(function* (
        resendAfterSocketLoss: boolean,
      ) {
        yield* SubscriptionRef.set(
          supervisor.session,
          Option.some({ ...healthySession, client: lostClient }),
        );
        return yield* startThreadTurn({
          commandId: CommandId.make(`command-host-gone-${resendAfterSocketLoss}`),
          threadId: v2ThreadId,
          message: {
            messageId: MessageId.make(`message-host-gone-${resendAfterSocketLoss}`),
            role: 'user',
            text: 'hello',
            attachments: [],
          },
          resendAfterSocketLoss,
        }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.flip,
          Effect.forkChild,
        );
      });

      const optedOut = yield* send(false);
      expect((yield* Fiber.join(optedOut))._tag).toBe('RpcClientError');

      const waiting = yield* send(true);
      yield* SubscriptionRef.set(supervisor.state, {
        ...CONNECTED_STATE,
        phase: 'backoff' as const,
      });
      yield* TestClock.adjust('2 minutes');
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* SubscriptionRef.set(supervisor.state, AVAILABLE_CONNECTION_STATE);
      expect((yield* Fiber.join(waiting))._tag).toBe('RpcClientError');
      expect(commands.map((command) => command.commandId)).toEqual([
        'command-host-gone-false',
        'command-host-gone-true',
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  const turnSends = [
    {
      name: 'queued message sent now',
      method: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      send: (commandId: CommandId) =>
        resumeThreadQueue({ commandId, threadId: v2ThreadId, runId: RunId.make('queued') }),
    },
    {
      name: 'queued message steered',
      method: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      send: (commandId: CommandId) =>
        promoteQueuedRun({
          commandId,
          threadId: v2ThreadId,
          queuedRunId: RunId.make('queued'),
          targetRunId: RunId.make('running'),
        }),
    },
  ] as const;

  const sendFailingFirstAttempt = Effect.fn('TestEnvironmentCommands.sendFailingFirstAttempt')(
    function* (turnSend: (typeof turnSends)[number], failure: Effect.Effect<never, Refused>) {
      const supervisor = yield* makeSupervisor({ commands: [] });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const attempts: string[] = [];
      const firstAttemptFailed = yield* Deferred.make<void>();
      const healthyMethod = (
        healthySession.client as unknown as Record<
          string,
          (input: unknown) => Effect.Effect<unknown>
        >
      )[turnSend.method]!;
      const failingClient = {
        ...healthySession.client,
        [turnSend.method]: (input: { readonly commandId: CommandId }) =>
          Effect.gen(function* () {
            attempts.push(input.commandId);
            if (attempts.length > 1) return yield* healthyMethod(input);
            yield* SubscriptionRef.set(supervisor.session, Option.none());
            yield* Deferred.succeed(firstAttemptFailed, undefined);
            return yield* failure;
          }),
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({ ...healthySession, client: failingClient }),
      );
      const sendFiber = yield* turnSend
        .send(CommandId.make('command-turn-send'))
        .pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
      yield* Deferred.await(firstAttemptFailed);
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({ ...healthySession, client: failingClient }),
      );
      return { exit: yield* Fiber.await(sendFiber), attempts };
    },
  );

  it.effect.each(turnSends)('resends a $name lost to a session close', (turnSend) =>
    Effect.gen(function* () {
      const { exit, attempts } = yield* sendFailingFirstAttempt(
        turnSend,
        Effect.failCause(Cause.interrupt()),
      );

      expect(attempts).toEqual(['command-turn-send', 'command-turn-send']);
      expect(Exit.isSuccess(exit)).toBe(true);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  // t3 checks this on a new thread's first message (`launchThread`), which the fork left behind;
  // a queued message the host refused is resent no more than one would be.
  it.effect("doesn't resend a queued message the server refused", () =>
    Effect.gen(function* () {
      const { exit, attempts } = yield* sendFailingFirstAttempt(
        turnSends[0],
        Effect.fail(new Refused()),
      );

      expect(attempts).toEqual(['command-turn-send']);
      expect(Exit.isFailure(exit)).toBe(true);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect.each(['waiting', 'completed', 'rolled_back'] as const)(
    'dispatches Stop for %s runs with background commands except rollback',
    (status) =>
      Effect.gen(function* () {
        const waitingRunId = RunId.make('run-waiting');
        const projection: OrchestrationV2ThreadProjection = {
          ...v2Projection,
          runs: [
            {
              id: waitingRunId,
              threadId: v2ThreadId,
              ordinal: 1,
              providerInstanceId: v2Projection.thread.providerInstanceId,
              modelSelection: v2Projection.thread.modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make('message-waiting'),
              rootNodeId: null,
              activeAttemptId: null,
              status,
              requestedAt: v2Now,
              startedAt: v2Now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          ],
          turnItems: [
            {
              id: TurnItemId.make('background-command'),
              threadId: v2ThreadId,
              runId: waitingRunId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: 'running',
              title: null,
              startedAt: v2Now,
              completedAt: null,
              updatedAt: v2Now,
              type: 'command_execution',
              input: 'vp run dev',
            },
          ],
        };
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({ commands });

        const result = yield* interruptThreadTurn({ threadId: v2ThreadId, projection }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );

        expect(result).toEqual({ sequence: status === 'rolled_back' ? 0 : 1 });
        expect(commands).toEqual(
          status === 'rolled_back'
            ? []
            : [
                {
                  type: 'run.interrupt',
                  commandId: expect.any(String),
                  threadId: v2ThreadId,
                  runId: waitingRunId,
                  holdQueue: true,
                },
              ],
        );
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    'a native subagent stop targets its owning run rather than holding the parent queue',
    () =>
      Effect.gen(function* () {
        const subagentId = NodeId.make('native-subagent');
        const runId = RunId.make('settled-owner-run');
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({ commands });
        const projection: OrchestrationV2ThreadProjection = {
          ...v2Projection,
          subagents: [
            {
              id: subagentId,
              threadId: v2ThreadId,
              runId,
              parentNodeId: NodeId.make('owner-node'),
              origin: 'provider_native',
              createdBy: 'agent',
              driver: ProviderDriverKind.make('claudeAgent'),
              providerInstanceId: ProviderInstanceId.make('claudeAgent'),
              providerThreadId: null,
              childThreadId: ThreadId.make('native-child-thread'),
              nativeTaskRef: null,
              prompt: 'Work',
              title: null,
              model: null,
              result: null,
              status: 'running',
              startedAt: v2Now,
              completedAt: null,
              updatedAt: v2Now,
            },
          ],
        };
        yield* interruptThreadTurn({
          commandId: CommandId.make('native-stop'),
          threadId: v2ThreadId,
          subagentId,
          projection,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        expect(commands).toEqual([
          {
            type: 'subagent.stop',
            commandId: 'native-stop',
            threadId: v2ThreadId,
            runId,
            subagentId,
          },
        ]);
      }).pipe(Effect.provide(layerTestRandom)),
  );
});

// The fork's own cases: what its commands promise that t3's file does not check.
describe("the conversation's commands", () => {
  it.effect("keeps a lost message's resend in force through backoff and a reconnect", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const firstAttemptLost = yield* Deferred.make<void>();
      const lostClient = {
        ...healthySession.client,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.gen(function* () {
            commands.push(command);
            yield* SubscriptionRef.set(supervisor.session, Option.none());
            yield* Deferred.succeed(firstAttemptLost, undefined);
            return yield* lostSocket();
          }),
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({ ...healthySession, client: lostClient }),
      );

      const sendFiber = yield* startThreadTurn({
        ...message,
        commandId: CommandId.make('command-through-reconnect'),
      }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Deferred.await(firstAttemptLost);
      // The supervisor backs off, tries again, and probes on the way: none of it stops the resend.
      for (const phase of ['backoff', 'connecting', 'backoff', 'connecting'] as const) {
        yield* SubscriptionRef.set(supervisor.state, { ...CONNECTED_STATE, phase });
        yield* TestClock.adjust('30 seconds');
        expect(sendFiber.pollUnsafe()).toBeUndefined();
      }
      yield* SubscriptionRef.set(supervisor.state, CONNECTED_STATE);
      yield* SubscriptionRef.set(supervisor.session, Option.some(healthySession));

      expect(yield* Fiber.join(sendFiber)).toEqual({ sequence: 2 });
      expect(commands.map((command) => command.commandId)).toEqual([
        'command-through-reconnect',
        'command-through-reconnect',
      ]);
      expect(commands[1]).toEqual(commands[0]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect('runs each command a composer names, by the commandId it names', () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const projection = {
        ...v2Projection,
        runs: [{ id: 'run-sprocket-1', status: 'running' }],
      } as unknown as OrchestrationV2ThreadProjection;
      const requestId = RuntimeRequestId.make('request-sprocket-1');
      const queuedRunId = RunId.make('run-sprocket-2');
      const composed: readonly ComposerCommand[] = [
        {
          type: 'send-message',
          input: { ...message, commandId: CommandId.make('composer-send'), dispatchMode: 'queue' },
        },
        {
          type: 'interrupt',
          input: { threadId, projection, commandId: CommandId.make('composer-stop') },
        },
        {
          type: 'answer-approval',
          input: {
            threadId,
            requestId,
            decision: 'accept',
            commandId: CommandId.make('composer-yes'),
          },
        },
        {
          type: 'answer-questions',
          input: {
            threadId,
            requestId,
            answers: { scope: 'Both' },
            commandId: CommandId.make('composer-answer'),
          },
        },
        { type: 'resume-queue', input: { threadId, commandId: CommandId.make('composer-resume') } },
        {
          type: 'resume-queue',
          input: { threadId, runId: queuedRunId, commandId: CommandId.make('composer-run-one') },
        },
        {
          type: 'send-queued-now',
          input: {
            threadId,
            queuedRunId,
            targetRunId: RunId.make('run-sprocket-1'),
            commandId: CommandId.make('composer-send-now'),
          },
        },
        {
          type: 'remove-queued-message',
          input: { threadId, runId: queuedRunId, commandId: CommandId.make('composer-remove') },
        },
        {
          type: 'set-runtime-mode',
          input: {
            threadId,
            runtimeMode: 'auto-accept-edits',
            commandId: CommandId.make('composer-mode'),
          },
        },
      ];
      for (const command of composed) {
        yield* composerCommand(command).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
      }
      expect(commands.map((command) => [command.type, command.commandId])).toEqual([
        ['message.dispatch', 'composer-send'],
        ['run.interrupt', 'composer-stop'],
        ['runtime-request.respond', 'composer-yes'],
        ['runtime-request.respond', 'composer-answer'],
        ['queue.resume', 'composer-resume'],
        ['queued-run.start', 'composer-run-one'],
        ['queued-message.promote-to-steer', 'composer-send-now'],
        ['queued-run.cancel', 'composer-remove'],
        ['thread.runtime-mode.set', 'composer-mode'],
      ]);
      expect(commands[0]).toMatchObject({ dispatchMode: { type: 'queue_after_active' } });
      expect(commands[1]).toMatchObject({ runId: 'run-sprocket-1' });
      expect(commands[2]).toMatchObject({ requestId, decision: 'accept' });
      expect(commands[3]).toMatchObject({ requestId, answers: { scope: 'Both' } });
      expect(commands[4]).toEqual({ type: 'queue.resume', commandId: 'composer-resume', threadId });
      expect(commands[5]).toMatchObject({ runId: queuedRunId });
      expect(commands[6]).toMatchObject({ queuedRunId, targetRunId: 'run-sprocket-1' });
      expect(commands[7]).toMatchObject({ runId: queuedRunId });
      expect(commands[8]).toEqual({
        type: 'thread.runtime-mode.set',
        commandId: 'composer-mode',
        threadId,
        runtimeMode: 'auto-accept-edits',
      });
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("detaches each provider session by an id made from the one command's id", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands });
      const projection = {
        ...v2Projection,
        providerSessions: [{ id: 'provider-session-1' }, { id: 'provider-session-2' }],
      } as unknown as OrchestrationV2ThreadProjection;

      const result = yield* stopThreadSession({
        commandId: CommandId.make('stop-session'),
        threadId: v2ThreadId,
        projection,
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(result).toEqual({ sequence: 2 });
      expect(commands).toEqual([
        {
          type: 'provider-session.detach',
          commandId: 'stop-session:detach:provider-session-1',
          threadId: v2ThreadId,
          providerSessionId: 'provider-session-1',
          reason: 'client-requested',
        },
        {
          type: 'provider-session.detach',
          commandId: 'stop-session:detach:provider-session-2',
          threadId: v2ThreadId,
          providerSessionId: 'provider-session-2',
          reason: 'client-requested',
        },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );
});
