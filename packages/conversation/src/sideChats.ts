/**
 * A session's side chats, Consola's own (CON-262): the side chats `/side` and `/btw` started from
 * the session's thread (t3's `thread.fork` with `sideChat: true`, which forks the thread at its
 * last settled point into a thread of its own), listed as the session's host has them now.
 *
 * t3's client found a thread's side chats in its shell (the thread list beside a thread, with each
 * thread's `lineage`), which a session's host no longer serves (CON-222): a conversation's client
 * follows one thread, and a thread's own events never carry the forks made from it. So the host
 * lists them itself, as a subscription: the list as it is when the client subscribes, then the
 * list again each time it changes (a side chat started, deleted or renamed). The client follows a
 * listed side chat's thread as it follows the session's (`orchestration.subscribeThread`), and
 * sends it the same commands; the host serves no other thread. It does no I/O, and loads anywhere.
 */
import * as Schema from 'effect/Schema';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { EnvironmentAuthorizationError } from './auth.ts';
import { ThreadId } from './baseSchemas.ts';
import { RpcScopeAuthorization } from './rpc.ts';

export const SIDE_CHATS_WS_METHODS = {
  subscribe: 'sideChats.subscribe',
} as const;

/** One of the session's side chats: its thread, its title, and when it was started. */
export const SessionSideChat = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  /** When the side chat was started, in ISO form: the list's order. */
  createdAt: Schema.String,
});
export type SessionSideChat = typeof SessionSideChat.Type;

/** The session's side chats now, oldest first. */
export const SessionSideChats = Schema.Struct({
  sideChats: Schema.Array(SessionSideChat),
});
export type SessionSideChats = typeof SessionSideChats.Type;

export const WsSideChatsSubscribeRpc = Rpc.make(SIDE_CHATS_WS_METHODS.subscribe, {
  payload: Schema.Struct({}),
  success: SessionSideChats,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/** The side chats' one method, beside the thread's (`WsThreadRpcGroup`). */
export const SideChatsRpcGroup =
  RpcGroup.make(WsSideChatsSubscribeRpc).middleware(RpcScopeAuthorization);
