// @effect-diagnostics nodeBuiltinImport:off - The test's host is a Node process on this machine.
/**
 * The client against a real session host: `@consola/host`'s replay session (`testing/replayHost.ts`),
 * reached the way a page reaches one, over HTTP and a WebSocket, signed in with a pass, as
 * `@consola/host`'s `src/testing/hostClient.ts` connects its raw client. It sends the fixture's
 * message, follows the thread to its end, then drops the socket and follows the same thread on
 * the next one, from its last sequence. Another follows a session live to its end, stops its host
 * (which keeps the session's record as it stops), and finds the same projection once the
 * conversation has switched to the record, and again from the record alone.
 */
import {
  EnvironmentId,
  MessageId,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from '@consola/conversation';
import { loadReplay, REPLAY_TITLE } from '@consola/host/src/testing/replay.ts';
import { describe, expect, it } from '@effect/vitest';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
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
import { readAttachmentImage } from './operations/attachmentRead.ts';
import { startThreadTurn, uploadAttachment } from './operations/commands.ts';
import type { AttachmentToUpload } from './operations/commands.ts';
import { errorDisplayMessage } from './errors/translatable.ts';
import { getInitialServerConfig } from './rpc/client.ts';
import { openLiveConversation, openStoredConversation } from './state/conversation.ts';
import type {
  Conversation,
  ConversationRecordSource,
  ConversationState,
} from './state/conversation.ts';
import { followThread } from './state/thread.ts';
import { imageToUpload, pngBytes } from './testing/attachments.ts';
import { ASSISTANT_TEXT, startReplayHost } from './testing/replayHost.ts';
import type { ReplayHost } from './testing/replayHost.ts';

const WAIT = Duration.seconds(60);

/** The client's layers for `host`: the page's WebSocket and fetch, a supervisor for its session. */
const clientLayer = (host: ReplayHost, pass: Effect.Effect<string> = Effect.succeed(host.pass)) =>
  EnvironmentSupervisor.layer(
    new HostConnectionTarget({
      environmentId: EnvironmentId.make(host.sessionId),
      label: "Sprocket's host",
    }),
  ).pipe(
    Layer.provide(
      HostConnection.layerWebSocket({
        httpBaseUrl: host.httpBaseUrl,
        pass,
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

const answered = (text: string | null) => text !== null && text.includes(ASSISTANT_TEXT);

/** A projection as a view reads it, in the wire's JSON, so two can be compared as data. */
const projectionJson = Schema.encodeSync(
  Schema.toCodecJson(Schema.NullOr(OrchestrationV2ThreadProjection)),
);

/**
 * A projection's JSON less what its host's stop changes once the turn has settled: its provider
 * sessions (stopped) and when it last changed.
 */
const lessTheStop = (projection: OrchestrationV2ThreadProjection | null) => {
  const json = projectionJson(projection) as Record<string, unknown> | null;
  return json === null ? null : { ...json, providerSessions: [], updatedAt: null };
};

/** A record's JSON text, parsed as the app's client parses the route's answer. */
const decodeJsonText = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const stateWhere = (conversation: Conversation, holds: (state: ConversationState) => boolean) =>
  SubscriptionRef.changes(conversation.state).pipe(
    Stream.filter(holds),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

describe("a conversation with a session's host", () => {
  it.live(
    'uploads an image in chunks, answers it again for the same id, and refuses one too large before anything is sent',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-attachments';
        const host = yield* startReplayHost(sessionId);

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const threadId = ThreadId.make(sessionId);
          const thread = yield* followThread(threadId);
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'connected'),
            Stream.runHead,
          );
          yield* thread.live;

          // 1.2 MB: three chunks, each far under the frame's cap, read one at a time.
          const bytes = pngBytes(1_200_000);
          const reads: Array<readonly [number, number]> = [];
          const image = imageToUpload(bytes, '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a', reads);
          const stored = yield* uploadAttachment(threadId, image);
          expect(stored).toMatchObject({
            type: 'image',
            name: 'catalog-portal.png',
            mimeType: 'image/png',
            sizeBytes: 1_200_000,
          });
          expect(stored.id.startsWith(`${sessionId}-`)).toBe(true);
          expect(reads).toEqual([
            [0, 524_288],
            [524_288, 524_288],
            [1_048_576, 151_424],
          ]);

          // The same upload again, as a message sent again carries it: nothing is read or sent.
          reads.length = 0;
          expect(yield* uploadAttachment(threadId, image)).toEqual(stored);
          expect(reads).toEqual([]);

          // No message carries it yet, so it is nobody's to read back.
          if (stored.type !== 'image') return yield* Effect.die('not stored as an image');
          expect(yield* readAttachmentImage(threadId, stored).pipe(Effect.flip)).toMatchObject({
            reason: 'not-found',
          });

          // Too large: said before anything is read, and no message reaches the thread.
          const tooLarge = imageToUpload(
            pngBytes(11 * 1024 * 1024),
            '0b0e5c3a-6a1f-4e2d-8c9b-7f6e5d4c3b2a',
            reads,
          );
          const refused = yield* startThreadTurn({
            threadId,
            message: {
              messageId: MessageId.make(`message:${sessionId}:1`),
              role: 'user',
              text: 'Look at this.',
              attachments: [tooLarge],
            },
          }).pipe(Effect.flip);
          expect(errorDisplayMessage(refused)).toBe(
            '"catalog-portal.png" is too large to attach: it is 11 MiB, and an image can be at most 10 MiB.',
          );
          expect(reads).toEqual([]);
          // Six 50 MiB files pass every rule for one file, and not together: refused as a whole,
          // before a byte of any is read.
          const archives: AttachmentToUpload[] = Array.from({ length: 6 }, (_, index) => ({
            uploadId: `1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c${index.toString().padStart(2, '0')}`,
            type: 'file',
            name: `catalog-portal-${index}.zip`,
            mimeType: 'application/zip',
            sizeBytes: 50 * 1024 * 1024,
            read: async (offset, length) => {
              reads.push([offset, length]);
              return new Uint8Array(length);
            },
          }));
          const together = yield* startThreadTurn({
            threadId,
            message: {
              messageId: MessageId.make(`message:${sessionId}:1`),
              role: 'user',
              text: 'Look at these.',
              attachments: archives,
            },
          }).pipe(Effect.flip);
          expect(errorDisplayMessage(together)).toBe(
            'These attachments are too large to send together: they are 300 MiB, and a message can carry at most 128 MiB.',
          );
          expect(reads).toEqual([]);
          const projection = yield* thread.live;
          expect(projection.turnItems.filter((item) => item.type === 'user_message')).toEqual([]);
        }).pipe(Effect.provide(clientLayer(host)), Effect.scoped, Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );

  it.live(
    'signs in, sends a message, follows the thread to its end, and resumes it on a new socket',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-conversation-client';
        const host = yield* startReplayHost(sessionId);
        const { text, variant } = yield* loadReplay('simple');

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const threadId = ThreadId.make(sessionId);
          const thread = yield* followThread(threadId);

          // Signed in: the session is up, and its config names the session's host.
          const config = yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'connected'),
            Stream.runHead,
            Effect.andThen(getInitialServerConfig()),
          );
          expect(config.environment.environmentId).toBe(sessionId);
          expect(config.providers.map((provider) => provider.driver)).toContain('claudeAgent');
          // The session's liveness probe (`server.probe`) is answered.
          const session = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
          yield* session.probe;
          yield* thread.live;

          yield* startThreadTurn({
            threadId,
            message: {
              messageId: MessageId.make(`message:${sessionId}:1`),
              role: 'user',
              text,
              attachments: [],
            },
            modelSelection: variant.modelSelection,
            titleSeed: text,
          });

          // The thread to its end: the run completes and the answer is there.
          const ended = yield* thread.projections.pipe(
            Stream.filter(
              (projection) =>
                projection.runs.some((run) => run.status === 'completed') &&
                projection.turnItems.some(
                  (item) => item.type === 'assistant_message' && answered(item.text),
                ),
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(ended.runs.map((run) => run.status)).toEqual(['completed']);
          const userMessages = ended.turnItems.filter((item) => item.type === 'user_message');
          expect(userMessages).toHaveLength(1);
          const before = yield* SubscriptionRef.get(thread.state);
          expect(before.status).toBe('live');

          // A new socket: the thread resumes from its last sequence, nothing lost or repeated.
          yield* supervisor.disconnect;
          yield* SubscriptionRef.changes(supervisor.session).pipe(
            Stream.filter(Option.isNone),
            Stream.runHead,
          );
          // With its session gone the thread is no longer live: it says so until the next one.
          const dropped = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter((state) => state.status !== 'live'),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(dropped.status).toBe('reconnecting');
          expect(dropped.stream.projection?.turnItems.map((item) => item.id)).toEqual(
            ended.turnItems.map((item) => item.id),
          );
          yield* supervisor.connect;
          const resumed = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter(
              (state) =>
                state.status === 'live' && state.synchronizations > before.synchronizations,
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(resumed.stream.sequence).toBeGreaterThanOrEqual(before.stream.sequence);
          expect(resumed.stream.projection?.runs.map((run) => run.status)).toEqual(['completed']);
          expect(
            resumed.stream.projection?.turnItems.filter((item) => item.type === 'user_message'),
          ).toHaveLength(1);
          expect(resumed.stream.projection?.turnItems.map((item) => item.id)).toEqual(
            ended.turnItems.map((item) => item.id),
          );
        }).pipe(Effect.provide(clientLayer(host)), Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );

  it.live(
    'follows a session live, and once it has ended shows it from its record, with the same projection',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-stored-record';
        const host = yield* startReplayHost(sessionId, { keepRecord: true });
        const { text, variant } = yield* loadReplay('simple');
        const threadId = ThreadId.make(sessionId);
        const turn = (n: number) =>
          startThreadTurn({
            threadId,
            message: {
              messageId: MessageId.make(`message:${sessionId}:${n}`),
              role: 'user',
              text,
              attachments: [],
            },
            modelSelection: variant.modelSelection,
            titleSeed: text,
          });

        // The record route, played: copying until the host has stopped and kept the session's
        // record, then that record, sealed by its runner, as cloud-api hands it over.
        const reads = yield* Ref.make(0);
        const source: ConversationRecordSource = {
          read: Effect.gen(function* () {
            yield* Ref.update(reads, (count) => count + 1);
            const kept = yield* host.keptRecord;
            if (kept === null) return { state: 'copying' };
            return {
              state: 'sealed',
              sealedBy: 'runner',
              refusal: null,
              record: yield* decodeJsonText(kept).pipe(Effect.orDie),
              droppedAppDocuments: [],
            };
          }),
        };

        // Every pass the client asks for, as cloud-web's would ask cloud-api for one.
        const passes = yield* Ref.make(0);
        const pass = Ref.update(passes, (count) => count + 1).pipe(Effect.as(host.pass));

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const conversation = yield* openLiveConversation(threadId, {
            source,
            interval: '200 millis',
          });
          yield* stateWhere(conversation, (state) => state.thread === 'live');
          yield* conversation.command(turn(1));

          // Live, to its end, each of the thread's last events seen arriving: the answer, the
          // generated title, the run completed, then its nodes completed and its provider thread
          // idle (the fixture's last event), so nothing the record holds comes after `seen` but
          // the thread's end, which its host stores as it stops (its provider session, stopped).
          const seen = yield* stateWhere(conversation, (state) => {
            const projection = state.stream.projection;
            return (
              projection !== null &&
              projection.turnItems.some(
                (item) => item.type === 'assistant_message' && answered(item.text),
              ) &&
              projection.thread.title === REPLAY_TITLE &&
              projection.runs.length > 0 &&
              projection.runs.every((run) => run.status === 'completed') &&
              projection.nodes.every((node) => node.status === 'completed') &&
              projection.providerThreads.length > 0 &&
              projection.providerThreads.every((thread) => thread.status === 'idle')
            );
          });
          expect(seen.phase).toBe('live');
          expect(seen.projectionFrom).toBe('host');
          expect(seen.record).toEqual({ kind: 'not-read' });
          // Nothing reads the record while the session runs.
          expect(yield* Ref.get(reads)).toBe(0);

          // The session ends: its host stops and keeps its record. Until the app says so, the
          // supervisor keeps trying the host.
          yield* host.stop;
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'backoff'),
            Stream.runHead,
          );
          yield* conversation.ended;

          // Once ended, the supervisor lets the host go: no attempt, so no pass asked for.
          const letGo = yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => !state.desired && state.phase === 'available'),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
          const passesAtEnd = yield* Ref.get(passes);
          yield* Effect.sleep(Duration.seconds(5));
          expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
            desired: false,
            phase: 'available',
            generation: letGo.generation,
          });
          expect(yield* Ref.get(passes)).toBe(passesAtEnd);

          // An ended conversation takes no message, in words, and sends nothing.
          const refused = yield* conversation.command(turn(2)).pipe(Effect.flip);
          expect(refused._tag).toBe('ConversationEndedError');
          expect(errorDisplayMessage(refused)).toContain('has ended');

          // Once sealed, the record is the source, and the projection is the one seen live, with
          // the thread's end its host stored as it stopped.
          const stored = yield* stateWhere(conversation, (state) => state.phase === 'stored');
          expect(stored.projectionFrom).toBe('record');
          expect(stored.thread).toBeNull();
          expect(stored.record).toMatchObject({ kind: 'sealed', sealedBy: 'runner', cutOff: null });
          expect(stored.stream.sequence).toBeGreaterThanOrEqual(seen.stream.sequence);
          expect(lessTheStop(stored.stream.projection)).toEqual(
            lessTheStop(seen.stream.projection),
          );
          expect(stored.stream.projection?.providerSessions.map((each) => each.status)).toEqual([
            'stopped',
          ]);
          expect(
            stored.stream.projection?.turnItems.some(
              (item) => item.type === 'assistant_message' && answered(item.text),
            ),
          ).toBe(true);

          // A page opened after the end reads it from the record alone, the same.
          const reopened = yield* openStoredConversation(threadId, {
            source,
            endedAt: yield* DateTime.now,
          });
          const again = yield* stateWhere(reopened, (state) => state.phase === 'stored');
          expect(projectionJson(again.stream.projection)).toEqual(
            projectionJson(stored.stream.projection),
          );
        }).pipe(Effect.provide(clientLayer(host, pass)), Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );

  it.live(
    'parks on a refused pass, and connects once a retry brings a good one',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-refused-pass';
        const host = yield* startReplayHost(sessionId);
        const pass = yield* Ref.make('not-the-pass');
        const asked = yield* Ref.make(0);

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const blocked = yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'blocked'),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          // The host refused the ticket, and the pass the app answered next was the same: no
          // socket opened, and the connection waits for the app.
          expect(blocked.lastFailure).toMatchObject({
            _tag: 'ConnectionBlockedError',
            reason: 'authentication',
            hop: 'server',
            httpStatus: 401,
          });
          expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
          expect(yield* Ref.get(asked)).toBe(2);

          // A refused pass is never used again, so a retry asks the app, and its good one connects.
          yield* Ref.set(pass, host.pass);
          yield* supervisor.retryNow;
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'connected'),
            Stream.runHead,
          );
          expect(Option.isSome(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
          expect(yield* Ref.get(asked)).toBe(3);
        }).pipe(
          Effect.provide(
            clientLayer(
              host,
              Ref.update(asked, (count) => count + 1).pipe(Effect.andThen(Ref.get(pass))),
            ),
          ),
          Effect.timeout(WAIT),
        );
      }).pipe(Effect.scoped),
    120_000,
  );

  it.live(
    'says why the host refused a thread, and asks it again when the person tries again',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-refused-thread';
        const host = yield* startReplayHost(sessionId);
        const source: ConversationRecordSource = { read: Effect.die('not read while live') };

        yield* Effect.gen(function* () {
          // A thread this session does not serve: the host refuses it, in its words.
          const conversation = yield* openLiveConversation(
            ThreadId.make('thread-sprocket-not-this-sessions'),
            { source },
          );
          const refused = yield* stateWhere(conversation, (state) => state.thread === 'failed');
          expect(refused.phase).toBe('live');
          expect(refused.error).toEqual(expect.any(String));
          expect(refused.error).not.toBe('');

          // Try again subscribes again: the thread loads, then is refused once more.
          const seen: Array<string | null> = [];
          yield* Effect.gen(function* () {
            yield* conversation.followAgain;
            yield* SubscriptionRef.changes(conversation.state).pipe(
              Stream.map((state) => state.thread),
              Stream.changes,
              Stream.tap((thread) => Effect.sync(() => seen.push(thread))),
              Stream.filter((thread) => thread === 'failed'),
              Stream.drop(1),
              Stream.runHead,
            );
          }).pipe(Effect.timeout(WAIT));
          expect(seen).toEqual(['failed', 'loading', 'failed']);
          expect((yield* SubscriptionRef.get(conversation.state)).error).toBe(refused.error);

          // Once ended, nothing is asked of the host again, and the host's words go.
          yield* conversation.ended;
          yield* conversation.followAgain;
          expect(yield* SubscriptionRef.get(conversation.state)).toMatchObject({
            phase: 'ended',
            thread: null,
            error: null,
          });
        }).pipe(Effect.provide(clientLayer(host)), Effect.timeout(WAIT));
      }).pipe(Effect.scoped),
    120_000,
  );

  it.live(
    'asks the app once more when the host refuses its pass, and connects on the next one',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-renewed-pass';
        const host = yield* startReplayHost(sessionId);
        const passes = yield* Ref.make(['not-the-pass', host.pass]);
        const states: string[] = [];

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.tap((state) => Effect.sync(() => states.push(state.phase))),
            Stream.filter((state) => state.phase === 'connected'),
            Stream.runHead,
          );
          expect(yield* Ref.get(passes)).toEqual([]);
          expect(states).not.toContain('blocked');
        }).pipe(
          Effect.provide(
            clientLayer(
              host,
              Ref.modify(passes, ([next = '', ...rest]) => [next, rest] as const),
            ),
          ),
          Effect.timeout(WAIT),
        );
      }).pipe(Effect.scoped),
    120_000,
  );
});
