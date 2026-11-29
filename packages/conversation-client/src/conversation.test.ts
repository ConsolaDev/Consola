// @effect-diagnostics nodeBuiltinImport:off - The test's host is a Node process on this machine.
/**
 * The client against a real session host: `@consola/host`'s replay session (`testing/replayHost.ts`),
 * reached the way a page reaches one, over HTTP and a WebSocket, signed in with a pass, as
 * `@consola/host`'s `src/testing/t3Client.ts` connects t3's own client. It sends the fixture's
 * message, follows the thread to its end, then drops the socket and follows the same thread on
 * the next one, from its last sequence.
 */
import { EnvironmentId, MessageId, ThreadId } from "@consola/conversation";
import { loadReplay } from "@consola/host/src/testing/replay.ts";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Socket from "effect/socket/Socket";

import * as Connectivity from "./connection/connectivity.ts";
import * as HostConnection from "./connection/host.ts";
import { HostConnectionTarget } from "./connection/model.ts";
import * as EnvironmentSupervisor from "./connection/supervisor.ts";
import * as Wakeups from "./connection/wakeups.ts";
import { startThreadTurn } from "./operations/commands.ts";
import { getInitialServerConfig } from "./rpc/client.ts";
import { followThread } from "./state/thread.ts";
import { ASSISTANT_TEXT, type ReplayHost, startReplayHost } from "./testing/replayHost.ts";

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

describe("a conversation with a session's host", () => {
  it.live(
    "signs in, sends a message, follows the thread to its end, and resumes it on a new socket",
    () =>
      Effect.gen(function* () {
        const sessionId = "session-sprocket-conversation-client";
        const host = yield* startReplayHost(sessionId);
        const { text, variant } = yield* loadReplay("simple");

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const threadId = ThreadId.make(sessionId);
          const thread = yield* followThread(threadId);

          // Signed in: the session is up, and its config names the session's host.
          const config = yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === "connected"),
            Stream.runHead,
            Effect.andThen(getInitialServerConfig()),
          );
          expect(config.environment.environmentId).toBe(sessionId);
          expect(config.providers.map((provider) => provider.driver)).toContain("claudeAgent");
          // The session's liveness probe (`server.probe`) is answered.
          const session = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
          yield* session.probe;
          yield* thread.live;

          yield* startThreadTurn({
            threadId,
            message: {
              messageId: MessageId.make(`message:${sessionId}:1`),
              role: "user",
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
                projection.runs.some((run) => run.status === "completed") &&
                projection.turnItems.some(
                  (item) => item.type === "assistant_message" && answered(item.text),
                ),
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(ended.runs.map((run) => run.status)).toEqual(["completed"]);
          const userMessages = ended.turnItems.filter((item) => item.type === "user_message");
          expect(userMessages).toHaveLength(1);
          const before = yield* SubscriptionRef.get(thread.state);
          expect(before.status).toBe("live");

          // A new socket: the thread resumes from its last sequence, nothing lost or repeated.
          yield* supervisor.disconnect;
          yield* SubscriptionRef.changes(supervisor.session).pipe(
            Stream.filter(Option.isNone),
            Stream.runHead,
          );
          // With its session gone the thread is no longer live: it says so until the next one.
          const dropped = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter((state) => state.status !== "live"),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(dropped.status).toBe("reconnecting");
          expect(dropped.stream.projection?.turnItems.map((item) => item.id)).toEqual(
            ended.turnItems.map((item) => item.id),
          );
          yield* supervisor.connect;
          const resumed = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter(
              (state) =>
                state.status === "live" && state.synchronizations > before.synchronizations,
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(resumed.stream.sequence).toBeGreaterThanOrEqual(before.stream.sequence);
          expect(resumed.stream.projection?.runs.map((run) => run.status)).toEqual(["completed"]);
          expect(
            resumed.stream.projection?.turnItems.filter((item) => item.type === "user_message"),
          ).toHaveLength(1);
          expect(resumed.stream.projection?.turnItems.map((item) => item.id)).toEqual(
            ended.turnItems.map((item) => item.id),
          );
        }).pipe(Effect.provide(clientLayer(host)), Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );

  it.live(
    "parks on a refused pass, and connects once a retry brings a good one",
    () =>
      Effect.gen(function* () {
        const sessionId = "session-sprocket-refused-pass";
        const host = yield* startReplayHost(sessionId);
        const pass = yield* Ref.make("not-the-pass");
        const asked = yield* Ref.make(0);

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const blocked = yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === "blocked"),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          // The host refused the ticket, and the pass the app answered next was the same: no
          // socket opened, and the connection waits for the app.
          expect(blocked.lastFailure).toMatchObject({
            _tag: "ConnectionBlockedError",
            reason: "authentication",
            hop: "server",
            httpStatus: 401,
          });
          expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
          expect(yield* Ref.get(asked)).toBe(2);

          // A refused pass is never used again, so a retry asks the app, and its good one connects.
          yield* Ref.set(pass, host.pass);
          yield* supervisor.retryNow;
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === "connected"),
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
    "asks the app once more when the host refuses its pass, and connects on the next one",
    () =>
      Effect.gen(function* () {
        const sessionId = "session-sprocket-renewed-pass";
        const host = yield* startReplayHost(sessionId);
        const passes = yield* Ref.make(["not-the-pass", host.pass]);
        const states: Array<string> = [];

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.tap((state) => Effect.sync(() => states.push(state.phase))),
            Stream.filter((state) => state.phase === "connected"),
            Stream.runHead,
          );
          expect(yield* Ref.get(passes)).toEqual([]);
          expect(states).not.toContain("blocked");
        }).pipe(
          Effect.provide(
            clientLayer(
              host,
              Ref.modify(passes, ([next = "", ...rest]) => [next, rest] as const),
            ),
          ),
          Effect.timeout(WAIT),
        );
      }).pipe(Effect.scoped),
    120_000,
  );
});
