/**
 * A side chat (CON-262) against a real session host: `@consola/host`'s replay session
 * (`testing/replayHost.ts`, in `full-access`), reached as a page reaches one. `/side` forks the
 * session's thread, the side chat reaches the client, takes its message and is listed; a start
 * that fails after the fork removes the empty side chat it left; at most one starts at a time.
 */
import { EnvironmentId, ThreadId } from '@consola/conversation';
import { describe, expect, it } from '@effect/vitest';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';

import * as Connectivity from './connection/connectivity.ts';
import * as HostConnection from './connection/host.ts';
import { HostConnectionTarget } from './connection/model.ts';
import * as EnvironmentSupervisor from './connection/supervisor.ts';
import * as Wakeups from './connection/wakeups.ts';
import { makeSideChatStarter, SIDE_CHAT_TITLE, startSideChat } from './operations/sideChat.ts';
import { getInitialServerConfig } from './rpc/client.ts';
import { followSideChats } from './state/sideChats.ts';
import type { SessionSideChat } from './state/sideChats.ts';
import { followThread } from './state/thread.ts';
import { startReplayHost } from './testing/replayHost.ts';
import type { ReplayHost } from './testing/replayHost.ts';

const WAIT = Duration.seconds(60);

const clientLayer = (host: ReplayHost) =>
  EnvironmentSupervisor.layer(
    new HostConnectionTarget({
      environmentId: EnvironmentId.make(host.sessionId),
      label: "Sprocket's host",
    }),
  ).pipe(
    Layer.provide(
      HostConnection.layerWebSocket({
        httpBaseUrl: host.httpBaseUrl,
        pass: Effect.succeed(host.pass),
      }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Connectivity.layerUnknown,
        Wakeups.layerNone,
        Socket.layerWebSocketConstructorGlobal,
        FetchHttpClient.layer,
      ),
    ),
  );

/** The session's side chats once `holds` says they are as expected. */
const listedWhere = (
  listed: SubscriptionRef.SubscriptionRef<readonly SessionSideChat[]>,
  holds: (ids: readonly string[]) => boolean,
) =>
  SubscriptionRef.changes(listed).pipe(
    Stream.map((chats) => chats.map((chat) => chat.threadId)),
    Stream.filter(holds),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

describe("a side chat on a session's host", () => {
  it.live(
    'starts one with its message, lists it, keeps one start at a time, and removes the empty one a failed start leaves',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-side-chats';
        const host = yield* startReplayHost(sessionId);
        const threadId = ThreadId.make(sessionId);

        yield* Effect.gen(function* () {
          const session = yield* followThread(threadId);
          const parent = yield* session.live;
          const config = yield* getInitialServerConfig();
          expect(config.environment.capabilities?.sideChats).toBe(true);
          const { sideChats } = yield* followSideChats();

          // One start at a time: a second asked for meanwhile starts nothing, and says nothing.
          const starter = makeSideChatStarter();
          const [started, meanwhile] = yield* Effect.all(
            [
              starter.start({
                sourceThreadId: threadId,
                runtimeMode: parent.thread.runtimeMode,
                message: {
                  text: 'Which file holds the parser?',
                  attachments: [],
                  titleSeed: 'Parser',
                },
              }),
              starter.start({ sourceThreadId: threadId, runtimeMode: parent.thread.runtimeMode }),
            ],
            { concurrency: 'unbounded' },
          );
          expect(meanwhile).toEqual({ started: false, reason: null });
          if (!started.started) throw new Error(`no side chat: ${started.reason}`);
          const sideChatId = started.threadId;
          expect(yield* listedWhere(sideChats, (ids) => ids.includes(sideChatId))).toEqual([
            sideChatId,
          ]);
          expect((yield* SubscriptionRef.get(sideChats))[0]?.title).toBeDefined();

          // The side chat holds the message; the session's thread does not.
          const sideChat = yield* followThread(sideChatId);
          const forked = yield* SubscriptionRef.changes(sideChat.state).pipe(
            Stream.map((state) => state.stream.projection),
            Stream.filter((projection) => (projection?.messages.length ?? 0) > 0),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(forked?.thread.lineage).toMatchObject({
            parentThreadId: sessionId,
            sideChat: true,
          });
          expect(
            forked?.thread.title === SIDE_CHAT_TITLE || forked?.thread.title === 'Parser',
          ).toBe(true);
          expect(forked?.messages.map((message) => message.text)).toEqual([
            'Which file holds the parser?',
          ]);
          expect((yield* session.live).messages).toEqual([]);

          // A start whose access mode the session host does not let change fails after the fork,
          // in the host's words, and the empty side chat it left is removed.
          const refused = yield* startSideChat({
            sourceThreadId: threadId,
            runtimeMode:
              parent.thread.runtimeMode === 'full-access' ? 'approval-required' : 'full-access',
          });
          expect(refused).toEqual({
            started: false,
            reason: 'This host does not offer thread.runtime-mode.set.',
          });
          expect(yield* listedWhere(sideChats, (ids) => ids.length === 1)).toEqual([sideChatId]);

          // A fork of a thread the session does not serve starts nothing.
          const foreign = yield* startSideChat({
            sourceThreadId: ThreadId.make('session-sprocket-elsewhere'),
            runtimeMode: parent.thread.runtimeMode,
          });
          expect(foreign).toEqual({
            started: false,
            reason: 'This host starts side chats of its session’s own thread alone.',
          });
        }).pipe(Effect.provide(clientLayer(host)), Effect.scoped, Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );
});
