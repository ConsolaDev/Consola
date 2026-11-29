import {
  EnvironmentId,
  MCP_APPS_WS_METHODS,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  ThreadId,
  TurnItemId,
} from "@consola/conversation";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { AVAILABLE_CONNECTION_STATE, HostConnectionTarget } from "../connection/model.ts";
import type { PreparedConnection, SupervisorConnectionState } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { mcpAppCommand, McpAppMessageRefused, sendAppMessage } from "./mcpApps.ts";

const threadId = ThreadId.make("session-sprocket");
const app = {
  server: "sprocket weather",
  tool: "show_weather",
  itemId: TurnItemId.make("item-sprocket-weather"),
};
const connected: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  phase: "connected",
};

/** A session that records each command and app request it is sent, and answers each. */
const recordingSession = (sent: Array<{ readonly method: string; readonly input: unknown }>) =>
  ({
    client: {
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
        Effect.sync(() => {
          sent.push({ method: ORCHESTRATION_V2_WS_METHODS.dispatchCommand, input: command });
          return { sequence: 3 };
        }),
      [MCP_APPS_WS_METHODS.mcpAppsToolInfo]: (input: unknown) =>
        Effect.sync(() => {
          sent.push({ method: MCP_APPS_WS_METHODS.mcpAppsToolInfo, input });
          return { callable: true, readOnly: true };
        }),
    },
  }) as unknown as RpcSession;

const withSession = Effect.fn("test.withSession")(
  function* <A, E, R>(
    sent: Array<{ readonly method: string; readonly input: unknown }>,
    effect: Effect.Effect<A, E, R>,
  ) {
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: new HostConnectionTarget({
        environmentId: EnvironmentId.make("session-sprocket"),
        label: "Sprocket's host",
      }),
      state: yield* SubscriptionRef.make(connected),
      session: yield* SubscriptionRef.make(Option.some(recordingSession(sent))),
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    return yield* effect.pipe(
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    );
  },
  Effect.provide(SecureRandom.layerWebCrypto),
);

describe("sendAppMessage", () => {
  it.effect("sends an app's words as the app's, queued after a running turn", () =>
    Effect.gen(function* () {
      const sent: Array<{ readonly method: string; readonly input: unknown }> = [];
      const answer = yield* withSession(
        sent,
        sendAppMessage({
          threadId,
          app,
          messageId: MessageId.make("message:sprocket:app"),
          text: "  Refresh Oslo  ",
        }),
      );
      expect(answer).toEqual({ sequence: 3 });
      expect(sent).toHaveLength(1);
      const command = sent[0]?.input as Record<string, unknown>;
      expect(command).toMatchObject({
        type: "message.dispatch",
        createdBy: "user",
        threadId,
        text: "Refresh Oslo",
        attachments: [],
        context: { version: 1, records: [], app },
        dispatchMode: { type: "queue_after_active" },
      });
    }),
  );

  it.effect.each([
    ["a slash command", "/clear", "command"],
    ["a skill mention", "  $deploy prod", "command"],
    ["nothing", "   ", "empty"],
    ["too much", "x".repeat(16_001), "too-long"],
  ] as const)("refuses %s before anything is sent", ([, text, reason]) =>
    Effect.gen(function* () {
      const sent: Array<{ readonly method: string; readonly input: unknown }> = [];
      const exit = yield* withSession(
        sent,
        sendAppMessage({ threadId, app, messageId: MessageId.make("message:sprocket:x"), text }),
      ).pipe(Effect.exit);
      const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
      expect(error).toBeInstanceOf(McpAppMessageRefused);
      expect((error as McpAppMessageRefused).reason).toBe(reason);
      expect(sent).toEqual([]);
    }),
  );
});

describe("mcpAppCommand", () => {
  it.effect("runs the request a command names, with its input", () =>
    Effect.gen(function* () {
      const sent: Array<{ readonly method: string; readonly input: unknown }> = [];
      const input = { threadId, itemId: app.itemId, name: "refresh_weather" };
      const info = yield* withSession(sent, mcpAppCommand({ type: "tool-info", input }));
      expect(info).toEqual({ callable: true, readOnly: true });
      expect(sent).toEqual([{ method: MCP_APPS_WS_METHODS.mcpAppsToolInfo, input }]);
    }),
  );
});
