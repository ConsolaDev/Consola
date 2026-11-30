/**
 * A conversation over a MessagePort, as the desktop's renderer will hold one: the client against
 * `@consola/host`'s replay session (`testing/replayHost.ts`), reached through a port that a stand-in
 * for desktop main relays to the host's socket (`testing/portRelay.ts`), with no pass of the
 * client's. It sends the fixture's message, loses the port mid-turn (after the host took the
 * command, before the client saw anything of the turn), and on the next port resends the message by
 * its `commandId` and follows the thread on from its last sequence to the turn's end, run once. A
 * second case loses the port mid-stream, once part of a paced turn has reached the client, and
 * follows the thread on from there, every item once.
 */
import { EnvironmentId, MessageId, ThreadId } from '@consola/conversation';
import { loadReplay } from '@consola/host/src/testing/replay.ts';
import { describe, expect, it } from '@effect/vitest';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';

import * as Connectivity from './connection/connectivity.ts';
import * as MessagePortConnection from './connection/messagePort.ts';
import { HostConnectionTarget } from './connection/model.ts';
import * as EnvironmentSupervisor from './connection/supervisor.ts';
import * as Wakeups from './connection/wakeups.ts';
import { startThreadTurn, uploadAttachment } from './operations/commands.ts';
import { getInitialServerConfig } from './rpc/client.ts';
import { followThread } from './state/thread.ts';
import { imageToUpload, pngBytes } from './testing/attachments.ts';
import { makePortRelay } from './testing/portRelay.ts';
import type { PortRelay } from './testing/portRelay.ts';
import { ASSISTANT_TEXT, startReplayHost } from './testing/replayHost.ts';

const WAIT = Duration.seconds(60);

/** The client's layers over `relay`'s ports: no socket constructor, no HTTP client, no pass. */
const clientLayer = (sessionId: string, relay: PortRelay) =>
  EnvironmentSupervisor.layer(
    new HostConnectionTarget({
      environmentId: EnvironmentId.make(sessionId),
      label: "Sprocket's host",
      local: true,
    }),
  ).pipe(
    Layer.provide(MessagePortConnection.layer({ port: relay.port })),
    Layer.provide(Layer.mergeAll(Connectivity.layerUnknown, Wakeups.layerNone)),
  );

const answered = (text: string | null) => text !== null && text.includes(ASSISTANT_TEXT);

describe('a conversation over a MessagePort', () => {
  it.live(
    "uploads an attachment over the port, in chunks, never in a message's frame",
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-port-attachments';
        const host = yield* startReplayHost(sessionId);
        const relay = makePortRelay(host);

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'connected'),
            Stream.runHead,
          );
          const reads: Array<readonly [number, number]> = [];
          const stored = yield* uploadAttachment(
            ThreadId.make(sessionId),
            imageToUpload(pngBytes(700_000), '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a', reads),
          );
          expect(stored).toMatchObject({ type: 'image', sizeBytes: 700_000 });
          expect(reads).toEqual([
            [0, 524_288],
            [524_288, 175_712],
          ]);
          expect(relay.portsOpened()).toBe(1);
        }).pipe(Effect.provide(clientLayer(sessionId, relay)), Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );

  it.live(
    'loses its port mid-turn, resends the message by its id on the next one, and resumes the thread',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-message-port';
        const host = yield* startReplayHost(sessionId);
        const { text, variant } = yield* loadReplay('simple');
        const relay = makePortRelay(host);

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const threadId = ThreadId.make(sessionId);
          const thread = yield* followThread(threadId);

          const config = yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'connected'),
            Stream.runHead,
            Effect.andThen(getInitialServerConfig()),
          );
          expect(config.environment.environmentId).toBe(sessionId);
          yield* thread.live;
          const before = yield* SubscriptionRef.get(thread.state);
          expect(relay.portsOpened()).toBe(1);

          // The port goes once the host has taken the message; the client has seen none of it.
          const dropped = relay.dropAtDispatchAnswer();
          const reconnecting = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter((state) => state.status === 'reconnecting'),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
            Effect.forkChild,
          );
          const messageId = MessageId.make(`message:${sessionId}:1`);
          yield* startThreadTurn({
            threadId,
            message: { messageId, role: 'user', text, attachments: [] },
            modelSelection: variant.modelSelection,
            titleSeed: text,
          });
          yield* Effect.promise(() => dropped);
          const midTurn = yield* Fiber.join(reconnecting);
          expect(midTurn.stream.projection?.runs).toEqual([]);
          expect(midTurn.stream.sequence).toBe(before.stream.sequence);

          // The thread to its end, on the next port.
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
          expect(relay.portsOpened()).toBe(2);
          // One run and one message: the resend went out with the same id, and the host replayed
          // its answer rather than running the turn again.
          expect(ended.runs.map((run) => run.status)).toEqual(['completed']);
          expect(ended.turnItems.filter((item) => item.type === 'user_message')).toHaveLength(1);
          const [sent, resent, ...more] = relay.dispatched;
          expect(more).toEqual([]);
          expect(sent?.port).toBe(1);
          expect(resent?.port).toBe(2);
          expect(resent?.commandId).toBeDefined();
          expect(resent?.commandId).toBe(sent?.commandId);
          // The second port's subscription resumed after the last sequence the first one applied.
          expect(relay.subscriptions).toEqual([
            { port: 1, afterSequence: undefined },
            { port: 2, afterSequence: before.stream.sequence },
          ]);
          const resumed = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter(
              (state) =>
                state.status === 'live' && state.synchronizations > before.synchronizations,
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(resumed.stream.sequence).toBeGreaterThan(before.stream.sequence);
        }).pipe(Effect.provide(clientLayer(sessionId, relay)), Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );

  it.live(
    'loses its port mid-stream, and follows the thread on from the last sequence it applied',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-port-mid-stream';
        // The fixture's frames 400 ms apart, so the turn streams for a few seconds.
        const host = yield* startReplayHost(sessionId, { paceMs: 400 });
        const { text, variant } = yield* loadReplay('simple');
        const relay = makePortRelay(host);

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const threadId = ThreadId.make(sessionId);
          const thread = yield* followThread(threadId);
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'connected'),
            Stream.runHead,
          );
          yield* thread.live;
          const before = yield* SubscriptionRef.get(thread.state);

          const reconnecting = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter((state) => state.status === 'reconnecting'),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
            Effect.forkChild,
          );
          // The state as the next port subscribes (`synchronizing`): by then every item the first
          // port delivered is applied, a frame that arrived as it dropped included, so its sequence
          // is the last one applied, which the subscription must resume after.
          const resuming = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter((state) => state.status === 'synchronizing'),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
            Effect.forkChild,
          );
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
          // Part of the turn has streamed: its run is there, not yet completed. Main drops the port.
          yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter(
              (state) =>
                state.stream.sequence > before.stream.sequence &&
                (state.stream.projection?.runs.length ?? 0) > 0 &&
                state.stream.projection?.runs.every((run) => run.status !== 'completed') === true,
            ),
            Stream.runHead,
          );
          relay.dropLatestPort();
          const midStream = yield* Fiber.join(reconnecting);
          expect(midStream.stream.sequence).toBeGreaterThan(before.stream.sequence);
          expect(midStream.stream.projection?.runs.map((run) => run.status)).not.toContain(
            'completed',
          );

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
          expect(relay.portsOpened()).toBe(2);
          // The command was answered before the drop, so nothing was resent; the second port's
          // subscription resumed after the last sequence the first one applied (no earlier than
          // where the drop found it: a frame already received may be applied after the drop is
          // seen), and every item arrived once.
          const resumedAt = (yield* Fiber.join(resuming)).stream.sequence;
          expect(resumedAt).toBeGreaterThanOrEqual(midStream.stream.sequence);
          expect(relay.dispatched.map((sent) => sent.port)).toEqual([1]);
          expect(relay.subscriptions).toEqual([
            { port: 1, afterSequence: undefined },
            { port: 2, afterSequence: resumedAt },
          ]);
          expect(ended.runs.map((run) => run.status)).toEqual(['completed']);
          expect(ended.turnItems.filter((item) => item.type === 'user_message')).toHaveLength(1);
          const ids = ended.turnItems.map((item) => item.id);
          expect(new Set(ids).size).toBe(ids.length);
        }).pipe(Effect.provide(clientLayer(sessionId, relay)), Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );
});
