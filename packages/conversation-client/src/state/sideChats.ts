/**
 * The session's side chats (CON-262), as its host lists them: the side chats `/side` and `/btw`
 * started from the session's thread, oldest first, followed on every session the supervisor opens
 * (`sideChats.subscribe`, `@consola/conversation/sideChats`). t3's client found them in its
 * shell, which a session's host no longer serves. A side chat's own thread is followed as the
 * session's is (`followThread`), over the same connection; this lists them alone.
 *
 * A host that does not offer side chats (its environment says no `sideChats`) lists none, and one
 * too old to serve the method leaves the list empty, waiting for the next session.
 */
import type { SessionSideChat } from '@consola/conversation/sideChats';
import { SIDE_CHATS_WS_METHODS } from '@consola/conversation/sideChats';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import type * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { subscribe } from '../rpc/client.ts';

export type { SessionSideChat } from '@consola/conversation/sideChats';

export interface SessionSideChats {
  /** The side chats the host lists now, oldest first: empty until it has said. */
  readonly sideChats: SubscriptionRef.SubscriptionRef<readonly SessionSideChat[]>;
}

/** Follows the session's side chats on the supervisor's sessions, in the caller's scope. */
export const followSideChats = Effect.fn('SideChats.follow')(function* (): Effect.fn.Return<
  SessionSideChats,
  never,
  EnvironmentSupervisor.EnvironmentSupervisor | Scope.Scope
> {
  const sideChats = yield* SubscriptionRef.make<readonly SessionSideChat[]>([]);
  yield* subscribe(
    SIDE_CHATS_WS_METHODS.subscribe,
    {},
    // A host that does not serve the method answers it as a defect: the list waits, empty, for
    // the next session, rather than ending.
    { onDefect: () => Effect.void },
  ).pipe(
    Stream.runForEach((listed) => SubscriptionRef.set(sideChats, listed.sideChats)),
    Effect.ignore,
    Effect.forkScoped,
  );
  return { sideChats };
});
