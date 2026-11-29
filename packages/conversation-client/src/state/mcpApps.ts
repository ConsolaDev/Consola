/**
 * What an MCP app's frame asks of its host, over the conversation's session: t3's MCP app
 * commands (`client-runtime`'s `state/mcpApps.ts`), each one of `@consola/conversation`'s
 * `mcpApps.*` methods. t3 wraps them in atoms for its React views; here they are plain effects
 * over the supervisor's current session, which a view (`conversation-ui`, 42.42) hands to the
 * frame's bridge (`../mcpApps/host.ts`) as its `callTool`, `readResource` and
 * `updateModelContext`. The host checks every call: it refuses a tool hidden from the app and
 * calls through the CLI that ran the app's tool.
 */
import {
  MCP_APPS_WS_METHODS,
  type McpAppCallToolInput,
  type McpAppReadResourceInput,
  type McpAppToolInfoInput,
  type McpAppUpdateModelContextInput,
} from "@consola/conversation";
import * as Effect from "effect/Effect";

import { request } from "../rpc/client.ts";

/** Calls one of the app's own server's tools, as the app asked. */
export const callTool = Effect.fn("McpApps.callTool")(function* (input: McpAppCallToolInput) {
  return yield* request(MCP_APPS_WS_METHODS.mcpAppsCallTool, input);
});

/** The definition of the tool the app was drawn for, which it reads from its host context. */
export const toolInfo = Effect.fn("McpApps.toolInfo")(function* (input: McpAppToolInfoInput) {
  return yield* request(MCP_APPS_WS_METHODS.mcpAppsToolInfo, input);
});

/** Reads one of the app's server's resources, as the app asked. */
export const readResource = Effect.fn("McpApps.readResource")(function* (
  input: McpAppReadResourceInput,
) {
  return yield* request(MCP_APPS_WS_METHODS.mcpAppsReadResource, input);
});

/** Sets what the app tells the model, kept as the app's, never as the person's message. */
export const updateModelContext = Effect.fn("McpApps.updateModelContext")(function* (
  input: McpAppUpdateModelContextInput,
) {
  return yield* request(MCP_APPS_WS_METHODS.mcpAppsUpdateModelContext, input);
});
