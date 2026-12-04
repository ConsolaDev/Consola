/**
 * A conversation's worktree setup, as its host reports it (`worktrees.subscribeSetup`,
 * `@consola/conversation/worktrees`): the stages of the worktree a first message's run waits on
 * (fetch, checkout, starting the agent), its phase and its error, or none.
 *
 * It is followed only while it can say something: while the host offers worktrees (its
 * environment's `worktrees` capability, read from each session's config) and the thread has a run
 * `preparing`, or a snapshot is still held (a finished or failed setup, which the host keeps for a
 * little while, then lets go). Otherwise nothing is asked of the host. A session that ends keeps
 * the snapshot held, and the next one follows it again; a session whose host offers no worktrees
 * drops it. A host too old to serve the method leaves it as it was, waiting for the next session.
 */
import type { OrchestrationV2ThreadProjection, ThreadId } from '@consola/conversation';
import { WORKTREES_WS_METHODS } from '@consola/conversation/worktrees';
import type { WorktreeSetupSnapshot } from '@consola/conversation/worktrees';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { subscribeDynamicWithSession } from '../rpc/client.ts';
import type { HostConfig } from '../rpc/hostWire.ts';
import type { RpcSession } from '../rpc/session.ts';

export type { WorktreeSetupSnapshot } from '@consola/conversation/worktrees';

export interface WorktreeSetupFollow {
  /** The setup the host reports now, or null: none yet, none any more, or none offered. */
  readonly worktreeSetup: SubscriptionRef.SubscriptionRef<WorktreeSetupSnapshot | null>;
}

/** Whether a host makes worktrees for its conversations, as its config says. */
export const hostOffersWorktrees = (config: HostConfig): boolean =>
  config.environment.capabilities?.worktrees === true;

/** Whether `session`'s host offers worktrees: false for one whose config never came. */
const offersOn = (session: RpcSession): Effect.Effect<boolean> =>
  session.initialConfig.pipe(
    Effect.map(hostOffersWorktrees),
    Effect.orElseSucceed(() => false),
  );

/** Whether the thread has a run waiting on its workspace (`preparing`). */
export const preparesWorktree = (projection: OrchestrationV2ThreadProjection): boolean =>
  projection.runs.some((run) => run.status === 'preparing');

/**
 * Follows `threadId`'s worktree setup on the supervisor's sessions, in the caller's scope.
 * `projections` is the thread as the client follows it (a `Conversation`'s `projections`).
 */
export const followWorktreeSetup = Effect.fn('WorktreeSetup.follow')(function* (
  threadId: ThreadId,
  projections: Stream.Stream<OrchestrationV2ThreadProjection>,
): Effect.fn.Return<
  WorktreeSetupFollow,
  never,
  EnvironmentSupervisor.EnvironmentSupervisor | Scope.Scope
> {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const worktreeSetup = yield* SubscriptionRef.make<WorktreeSetupSnapshot | null>(null);
  const preparing = yield* SubscriptionRef.make(false);

  yield* projections.pipe(
    Stream.runForEach((projection) => SubscriptionRef.set(preparing, preparesWorktree(projection))),
    Effect.forkScoped,
  );

  // A session whose host offers no worktrees drops the snapshot held; while there is no session,
  // it is kept for the next one.
  yield* SubscriptionRef.changes(supervisor.session).pipe(
    Stream.runForEach((session) =>
      Option.isNone(session)
        ? Effect.void
        : offersOn(session.value).pipe(
            Effect.flatMap((offers) =>
              offers ? Effect.void : SubscriptionRef.set(worktreeSetup, null),
            ),
          ),
    ),
    Effect.forkScoped,
  );

  // The subscription's input is asked of each session before anything is sent: a session whose
  // host offers no worktrees never answers it, so nothing is asked of that host.
  const inputOn = (session: RpcSession) =>
    offersOn(session).pipe(
      Effect.flatMap((offers) => (offers ? Effect.succeed({ threadId }) : Effect.never)),
    );

  yield* Stream.zipLatestAll(
    SubscriptionRef.changes(preparing),
    SubscriptionRef.changes(worktreeSetup),
  ).pipe(
    Stream.map(([prepares, held]) => prepares || held !== null),
    Stream.changes,
    Stream.switchMap((wanted) =>
      wanted
        ? subscribeDynamicWithSession(WORKTREES_WS_METHODS.subscribeSetup, inputOn, {
            // A host that does not serve the method answers it as a defect: the setup waits, as
            // it was, for the next session, rather than ending.
            onDefect: () => Effect.void,
          }).pipe(Stream.catchCause(() => Stream.empty))
        : Stream.empty,
    ),
    // Only the session there is now speaks: a value of one the supervisor has replaced is dropped.
    Stream.runForEach(([session, snapshot]) =>
      SubscriptionRef.get(supervisor.session).pipe(
        Effect.flatMap((current) =>
          Option.isSome(current) && current.value === session
            ? SubscriptionRef.set(worktreeSetup, snapshot)
            : Effect.void,
        ),
      ),
    ),
    Effect.forkScoped,
  );

  return { worktreeSetup };
});
