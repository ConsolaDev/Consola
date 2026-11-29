import { EnvironmentId } from "@consola/conversation";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import type { RpcSession } from "../rpc/session.ts";
import * as Connectivity from "./connectivity.ts";
import { ConnectionDriver } from "./driver.ts";
import {
  type ConnectionAttemptError,
  ConnectionBlockedError,
  ConnectionTransientError,
  HostConnectionTarget,
  type SupervisorConnectionPhase,
} from "./model.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as Wakeups from "./wakeups.ts";

const target = new HostConnectionTarget({
  environmentId: EnvironmentId.make("session-sprocket"),
  label: "Sprocket's host",
});

/** A session that stays up until `lost` is completed, then closes as a dropped socket. */
const sessionUntil = (lost: Deferred.Deferred<never, ConnectionAttemptError>): RpcSession =>
  ({
    initialConfig: Effect.never,
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Deferred.await(lost),
  }) as unknown as RpcSession;

/**
 * A driver whose attempts answer, in order, from `outcomes` (the last one repeats), counting each
 * attempt in `attempts`.
 */
const driverOf = (
  attempts: Ref.Ref<number>,
  outcomes: ReadonlyArray<ConnectionAttemptError | RpcSession>,
) =>
  Layer.succeed(
    ConnectionDriver,
    ConnectionDriver.of({
      connect: Effect.fn("ConnectionDriver.connect")(function* () {
        const index = yield* Ref.getAndUpdate(attempts, (count) => count + 1);
        const outcome = outcomes[Math.min(index, outcomes.length - 1)]!;
        if (!("closed" in outcome)) return yield* outcome;
        return {
          prepared: { environmentId: target.environmentId, label: target.label, target, httpBaseUrl: null },
          session: outcome,
        };
      }),
      checkHost: Effect.fn("ConnectionDriver.checkHost")(function* () {
        return "unchecked" as const;
      }),
    }),
  );

const supervisorLayer = (driver: Layer.Layer<ConnectionDriver>) =>
  EnvironmentSupervisor.layer(target).pipe(
    Layer.provide(Layer.mergeAll(driver, Connectivity.layerUnknown, Wakeups.layerNone)),
  );

const phaseReached = Effect.fn("phaseReached")(function* (phase: SupervisorConnectionPhase) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  return yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.filter((state) => state.phase === phase),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
});

const transient = new ConnectionTransientError({ reason: "network", detail: "unreachable" });
const refused = new ConnectionBlockedError({
  reason: "authentication",
  detail: "The environment credential is invalid.",
  hop: "server",
});

describe("EnvironmentSupervisor", () => {
  it.effect("backs off after a failed attempt and connects on the next", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const lost = yield* Deferred.make<never, ConnectionAttemptError>();
      yield* Effect.gen(function* () {
        const backoff = yield* phaseReached("backoff");
        expect(backoff.lastFailure).toBe(transient);
        expect(backoff.retryAt).not.toBeNull();
        yield* TestClock.adjust("3 seconds");
        const up = yield* phaseReached("connected");
        expect(up.attempt).toBe(2);
        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        expect(Option.isSome(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
      }).pipe(Effect.provide(supervisorLayer(driverOf(attempts, [transient, sessionUntil(lost)]))));
      expect(yield* Ref.get(attempts)).toBe(2);
    }),
  );

  it.effect("reconnects almost at once when a live session is lost", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const lost = yield* Deferred.make<never, ConnectionAttemptError>();
      const next = yield* Deferred.make<never, ConnectionAttemptError>();
      yield* Effect.gen(function* () {
        yield* phaseReached("connected");
        yield* Deferred.fail(lost, transient);
        yield* phaseReached("backoff");
        yield* TestClock.adjust("250 millis");
        const again = yield* phaseReached("connected");
        expect(again.generation).toBe(2);
      }).pipe(
        Effect.provide(
          supervisorLayer(driverOf(attempts, [sessionUntil(lost), sessionUntil(next)])),
        ),
      );
      expect(yield* Ref.get(attempts)).toBe(2);
    }),
  );

  it.effect("parks on a refused pass until the app retries", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const lost = yield* Deferred.make<never, ConnectionAttemptError>();
      yield* Effect.gen(function* () {
        const blocked = yield* phaseReached("blocked");
        expect(blocked.lastFailure).toBe(refused);
        yield* TestClock.adjust("10 minutes");
        expect(yield* Ref.get(attempts)).toBe(1);
        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        yield* supervisor.retryNow;
        yield* phaseReached("connected");
      }).pipe(Effect.provide(supervisorLayer(driverOf(attempts, [refused, sessionUntil(lost)]))));
      expect(yield* Ref.get(attempts)).toBe(2);
    }),
  );
});
