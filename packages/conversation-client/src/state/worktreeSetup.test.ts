import { EnvironmentId, MessageId, RunId, ThreadId } from '@consola/conversation';
import type { OrchestrationV2Run, OrchestrationV2ThreadProjection } from '@consola/conversation';
import { WORKTREES_WS_METHODS } from '@consola/conversation/worktrees';
import type {
  WorktreeSetupActionInput,
  WorktreeSetupSnapshot,
  WorktreeSetupSubscribeInput,
} from '@consola/conversation/worktrees';
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import { AVAILABLE_CONNECTION_STATE, HostConnectionTarget } from '../connection/model.ts';
import type { PreparedConnection, SupervisorConnectionState } from '../connection/model.ts';
import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { worktreeSetupAction } from '../operations/worktreeSetup.ts';
import type { HostConfig } from '../rpc/hostWire.ts';
import type { RpcSession } from '../rpc/session.ts';
import { v2Now, v2Projection } from './orchestrationV2TestFixtures.ts';
import { followWorktreeSetup, hostOffersWorktrees, preparesWorktree } from './worktreeSetup.ts';

const threadId = ThreadId.make('session-sprocket');
const connected: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  phase: 'connected',
};

const configOf = (offers: boolean): HostConfig => ({
  environment: {
    environmentId: EnvironmentId.make('session-sprocket'),
    label: "Sprocket's Mac",
    capabilities: offers ? { sideChats: true, worktrees: true } : { sideChats: true },
  },
  cwd: '/Users/sprocket/catalog-portal',
  providers: [],
});

const snapshotOf = (
  phase: WorktreeSetupSnapshot['phase'],
  sequence: number,
): WorktreeSetupSnapshot => ({
  threadId,
  phase,
  startedAt: '2026-12-04T10:00:00.000Z',
  endedAt: phase === 'running' ? null : '2026-12-04T10:00:05.000Z',
  branch: 'consola/1a2b3c4d',
  baseRef: 'main',
  worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
  setupScript: null,
  stages: [],
  error: null,
  sequence,
});

/**
 * A host that serves the setup's subscription as the machine host's tracker does: the snapshot it
 * holds now, then each change. It counts the subscriptions it was asked for and those still open.
 */
const setupHost = Effect.fnUntraced(function* (offers: boolean) {
  const tracker = yield* SubscriptionRef.make<WorktreeSetupSnapshot | null>(null);
  const asked: WorktreeSetupSubscribeInput[] = [];
  const open = yield* SubscriptionRef.make(0);
  const actions: WorktreeSetupActionInput[] = [];
  const session = {
    initialConfig: Effect.succeed(configOf(offers)),
    client: {
      [WORKTREES_WS_METHODS.subscribeSetup]: (input: WorktreeSetupSubscribeInput) =>
        SubscriptionRef.changes(tracker).pipe(
          Stream.onStart(
            Effect.suspend(() => {
              asked.push(input);
              return SubscriptionRef.update(open, (count) => count + 1);
            }),
          ),
          Stream.ensuring(SubscriptionRef.update(open, (count) => count - 1)),
        ),
      [WORKTREES_WS_METHODS.setupAction]: (input: WorktreeSetupActionInput) =>
        Effect.sync(() => {
          actions.push(input);
          return input.action === 'retry'
            ? { applied: false, reason: 'Nothing failed: the worktree is being made.' }
            : { applied: true };
        }),
    },
  } as unknown as RpcSession;
  return { session, tracker, asked, open, actions };
});

const supervisorOf = Effect.fn('test.supervisorOf')(function* (first: RpcSession) {
  const session = yield* SubscriptionRef.make(Option.some(first));
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new HostConnectionTarget({
      environmentId: EnvironmentId.make('session-sprocket'),
      label: "Sprocket's Mac",
    }),
    state: yield* SubscriptionRef.make(connected),
    session,
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  return { supervisor, session };
});

const run = (status: OrchestrationV2Run['status']): OrchestrationV2Run => ({
  id: RunId.make('run-sprocket-1'),
  threadId,
  ordinal: 1,
  providerInstanceId: v2Projection.thread.providerInstanceId,
  modelSelection: v2Projection.thread.modelSelection,
  providerThreadId: null,
  userMessageId: MessageId.make('message-sprocket-1'),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: v2Now,
  startedAt: null,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
  workspacePreparation: { type: 'worktree', baseRef: 'main', startFromOrigin: true },
});

const projectionWith = (runs: readonly OrchestrationV2Run[]): OrchestrationV2ThreadProjection => ({
  ...v2Projection,
  thread: { ...v2Projection.thread, id: threadId },
  runs: [...runs],
});

const valueWhere = <A>(ref: SubscriptionRef.SubscriptionRef<A>, holds: (value: A) => boolean) =>
  SubscriptionRef.changes(ref).pipe(
    Stream.filter(holds),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

/** Lets every fiber the follower forked run as far as it can. */
const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 50; turn += 1) yield* Effect.yieldNow;
});

describe('what the follower reads', () => {
  it('reads the capability from the host environment', () => {
    expect(hostOffersWorktrees(configOf(true))).toBe(true);
    expect(hostOffersWorktrees(configOf(false))).toBe(false);
  });

  it('reads a preparing run as a worktree being prepared, and nothing else', () => {
    expect(preparesWorktree(projectionWith([run('preparing')]))).toBe(true);
    for (const status of ['queued', 'starting', 'running', 'failed', 'completed'] as const) {
      expect(preparesWorktree(projectionWith([run(status)]))).toBe(false);
    }
    expect(preparesWorktree(projectionWith([]))).toBe(false);
  });
});

describe('followWorktreeSetup', () => {
  it.effect(
    'subscribes while a run prepares, holds the snapshot, and lets go once the host has none',
    () =>
      Effect.gen(function* () {
        const host = yield* setupHost(true);
        const { supervisor } = yield* supervisorOf(host.session);
        const thread = yield* SubscriptionRef.make(projectionWith([]));
        const follow = yield* followWorktreeSetup(threadId, SubscriptionRef.changes(thread)).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );

        // No run prepares and no snapshot is held: nothing is asked.
        yield* settle;
        expect(host.asked).toEqual([]);
        expect(yield* SubscriptionRef.get(follow.worktreeSetup)).toBeNull();

        // The first message's run prepares its worktree: the setup is followed.
        yield* SubscriptionRef.set(thread, projectionWith([run('preparing')]));
        yield* valueWhere(host.open, (count) => count === 1);
        expect(host.asked).toEqual([{ threadId }]);
        yield* SubscriptionRef.set(host.tracker, snapshotOf('running', 1));
        expect(
          (yield* valueWhere(follow.worktreeSetup, (snapshot) => snapshot !== null))?.phase,
        ).toBe('running');

        // The run starts: the snapshot is still held, so it is still followed to its end.
        yield* SubscriptionRef.set(thread, projectionWith([run('starting')]));
        yield* SubscriptionRef.set(host.tracker, snapshotOf('done', 2));
        yield* valueWhere(follow.worktreeSetup, (snapshot) => snapshot?.phase === 'done');
        yield* settle;
        expect(yield* SubscriptionRef.get(host.open)).toBe(1);

        // The host lets the finished setup go: so does the follower, and it asks no more.
        yield* SubscriptionRef.set(host.tracker, null);
        yield* valueWhere(follow.worktreeSetup, (snapshot) => snapshot === null);
        yield* valueWhere(host.open, (count) => count === 0);
        yield* settle;
        expect(host.asked).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect('asks nothing of a host that does not offer worktrees', () =>
    Effect.gen(function* () {
      const host = yield* setupHost(false);
      const { supervisor } = yield* supervisorOf(host.session);
      const follow = yield* followWorktreeSetup(
        threadId,
        Stream.make(projectionWith([run('preparing')])),
      ).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      yield* settle;
      expect(host.asked).toEqual([]);
      expect(yield* SubscriptionRef.get(follow.worktreeSetup)).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect(
    'follows the setup again on the next session, and drops it for one with no worktrees',
    () =>
      Effect.gen(function* () {
        const first = yield* setupHost(true);
        const { supervisor, session } = yield* supervisorOf(first.session);
        const follow = yield* followWorktreeSetup(
          threadId,
          Stream.make(projectionWith([run('preparing')])),
        ).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        yield* SubscriptionRef.set(first.tracker, snapshotOf('running', 1));
        yield* valueWhere(follow.worktreeSetup, (snapshot) => snapshot !== null);

        // The socket is lost: the snapshot is kept while there is no session.
        yield* SubscriptionRef.set(session, Option.none());
        yield* valueWhere(first.open, (count) => count === 0);
        expect((yield* SubscriptionRef.get(follow.worktreeSetup))?.phase).toBe('running');

        // The next session offers worktrees: the setup is followed there.
        const second = yield* setupHost(true);
        yield* SubscriptionRef.set(second.tracker, snapshotOf('done', 2));
        yield* SubscriptionRef.set(session, Option.some(second.session));
        yield* valueWhere(follow.worktreeSetup, (snapshot) => snapshot?.phase === 'done');
        expect(second.asked).toEqual([{ threadId }]);

        // A session with no worktrees: the snapshot goes, and nothing is asked of it.
        const third = yield* setupHost(false);
        yield* SubscriptionRef.set(session, Option.some(third.session));
        yield* valueWhere(follow.worktreeSetup, (snapshot) => snapshot === null);
        yield* settle;
        expect(third.asked).toEqual([]);
      }).pipe(Effect.scoped),
  );
});

describe('worktreeSetupAction', () => {
  it.effect("sends the card's action for the thread, and answers what the host said", () =>
    Effect.gen(function* () {
      const host = yield* setupHost(true);
      const { supervisor } = yield* supervisorOf(host.session);
      const act = (action: WorktreeSetupActionInput['action']) =>
        worktreeSetupAction(threadId, action).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );

      expect(yield* act('cancel')).toEqual({ applied: true });
      expect(yield* act('retry')).toEqual({
        applied: false,
        reason: 'Nothing failed: the worktree is being made.',
      });
      expect(host.actions).toEqual([
        { threadId, action: 'cancel' },
        { threadId, action: 'retry' },
      ]);
    }),
  );

  it.effect('says in words that a host which does not make worktrees did nothing', () =>
    Effect.gen(function* () {
      const notOffered = {
        _tag: 'NotOfferedByHost',
        method: WORKTREES_WS_METHODS.setupAction,
        message: `This host does not offer ${WORKTREES_WS_METHODS.setupAction}.`,
      };
      const session = {
        client: { [WORKTREES_WS_METHODS.setupAction]: () => Effect.die(notOffered) },
      } as unknown as RpcSession;
      const { supervisor } = yield* supervisorOf(session);

      expect(
        yield* worktreeSetupAction(threadId, 'current-checkout').pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        ),
      ).toEqual({ applied: false, reason: "Sprocket's Mac does not make worktrees." });
    }),
  );
});
