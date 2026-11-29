import {
  EnvironmentId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  ThreadId,
} from "@consola/conversation";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as RpcClientError from "effect/rpc/RpcClientError";

import { AVAILABLE_CONNECTION_STATE, HostConnectionTarget } from "../connection/model.ts";
import type { PreparedConnection, SupervisorConnectionState } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { startThreadTurn } from "./commands.ts";

const threadId = ThreadId.make("session-sprocket");
const connected: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  phase: "connected",
};

const lostSocket = () =>
  new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({ message: "socket closed", cause: null }),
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

const supervisorOf = Effect.fn("test.supervisorOf")(function* (first: RpcSession) {
  const session = yield* SubscriptionRef.make(Option.some(first));
  const state = yield* SubscriptionRef.make(connected);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new HostConnectionTarget({
      environmentId: EnvironmentId.make("session-sprocket"),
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
    messageId: MessageId.make("message:session-sprocket:1"),
    role: "user" as const,
    text: "Say hello to catalog-portal.",
    attachments: [],
  },
};

describe("startThreadTurn", () => {
  it.effect("resends a message lost with its socket on the next session, by the same commandId", () =>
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
      expect(sent[0]?.type).toBe("message.dispatch");
      expect(sent[1]?.commandId).toBe(sent[0]?.commandId);
      expect(sent[1]).toEqual(sent[0]);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect("names the commandId it is given", () =>
    Effect.gen(function* () {
      const sent: OrchestrationV2Command[] = [];
      const { supervisor } = yield* supervisorOf(
        sessionAnswering(sent, () => Effect.succeed({ sequence: 1 })),
      );
      yield* startThreadTurn({
        ...message,
        commandId: "command:sprocket:1" as OrchestrationV2Command["commandId"],
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
      expect(sent.map((command) => command.commandId)).toEqual(["command:sprocket:1"]);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect("does not resend once the supervisor stops trying", () =>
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
      const blocked: SupervisorConnectionState = { ...connected, phase: "blocked" };
      yield* SubscriptionRef.set(state, blocked);

      const exit = yield* Fiber.await(sending);
      expect(exit._tag).toBe("Failure");
      expect(sent).toHaveLength(1);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect("does not resend a command the host refused", () =>
    Effect.gen(function* () {
      const sent: OrchestrationV2Command[] = [];
      const { supervisor } = yield* supervisorOf(
        sessionAnswering(sent, () => Effect.fail({ _tag: "OrchestrationV2DispatchError" })),
      );
      const exit = yield* startThreadTurn(message).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.exit,
      );
      expect(exit._tag).toBe("Failure");
      expect(sent).toHaveLength(1);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );
});
