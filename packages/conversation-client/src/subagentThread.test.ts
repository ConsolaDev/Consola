/**
 * A subagent's thread against a real session host: `@consola/host`'s replay session of two Claude
 * subagents (`testing/replayHost.ts`), reached as a page reaches one. It is followed as any thread
 * is while it works, it stands as its root turn does, its items are read, and it takes no message.
 */
import { EnvironmentId, MessageId, ThreadId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import { loadReplay } from '@consola/host/src/testing/replay.ts';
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
import { startThreadTurn } from './operations/commands.ts';
import { getInitialServerConfig } from './rpc/client.ts';
import { readTurnItem } from './state/itemSource.ts';
import { followThread } from './state/thread.ts';
import type { ConversationThread } from './state/thread.ts';
import { deriveProviderSubagentStatus } from './state/threadExecution.ts';
import { deriveThreadSubagents } from './state/threadSubagents.ts';
import { startReplayHost } from './testing/replayHost.ts';
import type { ReplayHost } from './testing/replayHost.ts';

const FIXTURE = 'subagent';
const WAIT = Duration.seconds(60);
/** How long each recorded frame waits: a subagent works for about ten of them. */
const REPLAY_PACE_MS = 100;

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

/** The thread once `holds` says it is as expected. */
const threadWhere = (
  thread: ConversationThread,
  holds: (projection: OrchestrationV2ThreadProjection) => boolean,
) => thread.projections.pipe(Stream.filter(holds), Stream.runHead, Effect.map(Option.getOrThrow));

describe("a subagent's thread on a session's host", () => {
  it.live(
    'is followed from its task to its answer, read and never written',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-subagents';
        const { text, variant } = yield* loadReplay(FIXTURE);
        const host = yield* startReplayHost(sessionId, {
          fixture: FIXTURE,
          paceMs: REPLAY_PACE_MS,
        });
        const threadId = ThreadId.make(sessionId);
        const send = (to: ThreadId, messageId: string) =>
          startThreadTurn({
            threadId: to,
            message: {
              messageId: MessageId.make(messageId),
              role: 'user',
              text,
              attachments: [],
            },
            modelSelection: variant.modelSelection,
            titleSeed: text,
          });

        yield* Effect.gen(function* () {
          const session = yield* followThread(threadId);
          yield* session.live;
          const config = yield* getInitialServerConfig();
          expect(config.environment.capabilities?.subagentThreads).toBe(true);
          yield* send(threadId, `message:${sessionId}:1`);

          const working = yield* threadWhere(session, ({ subagents }) => subagents.length === 2);
          const [first, second] = deriveThreadSubagents(working);
          expect([first?.title, second?.title]).toEqual([
            'Read package.json',
            'Read tsconfig.json',
          ]);
          expect(first?.status).toBe('running');
          const child = first?.childThreadId;
          if (child == null) return yield* Effect.die(new Error('no thread'));

          // Followed as any thread is, on the same connection; it has no runs, and stands as its
          // root turn does.
          const subagent = yield* followThread(child);
          const joined = yield* subagent.live;
          expect(joined.thread.lineage).toMatchObject({
            parentThreadId: threadId,
            relationshipToParent: 'subagent',
          });
          expect(deriveProviderSubagentStatus(joined)?.status).toBe('running');
          // Claude says it ended a moment before its answer reaches the thread.
          const done = yield* threadWhere(
            subagent,
            (projection) =>
              deriveProviderSubagentStatus(projection)?.status === 'completed' &&
              projection.turnItems.some((item) => item.type === 'assistant_message'),
          );
          expect(done.runs).toEqual([]);
          expect(done.visibleTurnItems.map(({ item }) => item.type)).toEqual([
            'user_message',
            'dynamic_tool',
            'assistant_message',
          ]);
          expect(deriveProviderSubagentStatus(done)?.completedAt).not.toBeNull();

          // What its tool answered, read whole.
          const tool = done.turnItems.find((item) => item.type === 'dynamic_tool');
          if (tool === undefined) return yield* Effect.die(new Error('no tool'));
          const whole = yield* readTurnItem({ threadId: child, itemId: tool.id });
          expect(JSON.stringify(whole)).toContain('claude-read-only-fixture');

          const refused = yield* send(child, `message:${sessionId}:to-child`).pipe(Effect.flip);
          expect(String(refused)).toContain(child);
          expect((yield* SubscriptionRef.get(subagent.state)).status).toBe('live');

          // Another thread is refused, in the host's words.
          const other = yield* followThread(ThreadId.make('thread:subagent:0000000000000000'));
          const failed = yield* SubscriptionRef.changes(other.state).pipe(
            Stream.filter((state) => state.status === 'failed'),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(failed.error).toBe(
            'This host serves one thread, not thread:subagent:0000000000000000.',
          );

          const ended = yield* threadWhere(session, ({ runs }) => runs[0]?.status === 'completed');
          expect(deriveThreadSubagents(ended).map((each) => each.status)).toEqual([
            'completed',
            'completed',
          ]);
        }).pipe(Effect.provide(clientLayer(host)), Effect.scoped, Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );
});
