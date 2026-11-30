/**
 * What an MCP app's frame asks of its host, over the conversation's session: t3's MCP app
 * commands (`client-runtime`'s `state/mcpApps.ts`), each one of `@consola/conversation`'s
 * `mcpApps.*` methods, and the app's message to the model, sent as the app's. t3 wraps them in
 * atoms for its React views; here they are plain effects over the supervisor's current session.
 *
 * A view that may not load this module (it reaches the socket client: `conversation-ui`'s frame,
 * 42.42) names what it needs as data (`McpAppCommand`, by type alone), and the app that holds the
 * connection runs it with `mcpAppCommand`, through its conversation's `command`, as a composer's
 * commands run:
 *
 *   const runAppCommand = (command: McpAppCommand) =>
 *     runtime.runPromise(conversation.command(mcpAppCommand(command)));
 *
 * The host checks every call: it serves only an app drawn in its session's thread, refuses a tool
 * hidden from the app, and calls through the CLI that ran the app's tool, on the app's own server.
 * Whether a tool that writes may run is the person's, asked by the frame first.
 */
import {
  MCP_APPS_WS_METHODS,
  ORCHESTRATION_V2_WS_METHODS,
  messageStartsWithCommand,
} from '@consola/conversation';
import type {
  CommandId,
  OrchestrationV2GetTurnItemInput,
  OrchestrationV2GetTurnItemResult,
  MessageId,
  McpAppCallToolInput,
  McpAppCallToolResult,
  McpAppReadResourceInput,
  McpAppReadResourceResult,
  McpAppToolInfo,
  McpAppToolInfoInput,
  McpAppUpdateModelContextInput,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { startThreadTurn } from '../operations/commands.ts';
import { request } from '../rpc/client.ts';

/** Calls one of the app's own server's tools, as the app asked. */
export const callTool = Effect.fn('McpApps.callTool')(function* (input: McpAppCallToolInput) {
  return yield* request(MCP_APPS_WS_METHODS.mcpAppsCallTool, input);
});

/** The definition of the tool the app was drawn for, which it reads from its host context. */
export const toolInfo = Effect.fn('McpApps.toolInfo')(function* (input: McpAppToolInfoInput) {
  return yield* request(MCP_APPS_WS_METHODS.mcpAppsToolInfo, input);
});

/** Reads one of the app's server's resources, as the app asked. */
export const readResource = Effect.fn('McpApps.readResource')(function* (
  input: McpAppReadResourceInput,
) {
  return yield* request(MCP_APPS_WS_METHODS.mcpAppsReadResource, input);
});

/**
 * The row that drew the app, read whole (t3's `orchestration.getTurnItem`): the thread's
 * projection leaves a tool's result out, and the frame hands it to the app (t3's frame reads it
 * the same way, `useTurnItemDetail`).
 */
export const drawnCall = Effect.fn('McpApps.drawnCall')(function* (
  input: OrchestrationV2GetTurnItemInput,
) {
  return yield* request(ORCHESTRATION_V2_WS_METHODS.getTurnItem, input);
});

/** Sets what the app tells the model, kept as the app's, never as the person's message. */
export const updateModelContext = Effect.fn('McpApps.updateModelContext')(function* (
  input: McpAppUpdateModelContextInput,
) {
  return yield* request(MCP_APPS_WS_METHODS.mcpAppsUpdateModelContext, input);
});

/** The longest message an app may send the model, in characters. */
export const MCP_APP_MESSAGE_MAX_LENGTH = 16_000;

export interface SendAppMessageInput {
  readonly threadId: ThreadId;
  /** The app: its server and tool, and the row that drew it. */
  readonly app: { readonly server: string; readonly tool: string; readonly itemId: TurnItemId };
  readonly messageId: MessageId;
  /** Named by the view, so a retry it offers runs the same command again, never a second one. */
  readonly commandId?: CommandId;
  readonly text: string;
}

/** Why an app's message was not sent: a command (`/…`, `$…`), nothing to send, or too long. */
export class McpAppMessageRefused extends Schema.TaggedError<McpAppMessageRefused>()(
  'McpAppMessageRefused',
  { reason: Schema.Literals(['command', 'empty', 'too-long']) },
) {
  // biome-ignore lint/suspicious/useGetterReturn: the switch covers every case, which TypeScript checks
  override get message(): string {
    switch (this.reason) {
      case 'command':
        return 'An app cannot send a command, only a message.';
      case 'empty':
        return "The app's message is empty.";
      case 'too-long':
        return "The app's message is too long to send.";
    }
  }
}

/**
 * Sends the message an MCP app asked to send (`ui/message`), once the person let it through, as
 * the app's: the person sends it, so it is their command, but the words are marked as the app's
 * (`context.app`), so the model reads a line naming the app before them and a view draws them as
 * the app's, never as the person's. It waits for a running turn (`queue`), and refuses text the
 * orchestration or a provider would read as a command (`messageStartsWithCommand`).
 */
export const sendAppMessage = Effect.fn('McpApps.sendAppMessage')(function* (
  input: SendAppMessageInput,
) {
  const text = input.text.trim();
  if (text === '') return yield* new McpAppMessageRefused({ reason: 'empty' });
  if (text.length > MCP_APP_MESSAGE_MAX_LENGTH) {
    return yield* new McpAppMessageRefused({ reason: 'too-long' });
  }
  if (messageStartsWithCommand(text)) {
    return yield* new McpAppMessageRefused({ reason: 'command' });
  }
  return yield* startThreadTurn({
    threadId: input.threadId,
    ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
    dispatchMode: 'queue',
    message: {
      messageId: input.messageId,
      role: 'user',
      text,
      attachments: [],
      context: {
        version: 1,
        records: [],
        app: { server: input.app.server, tool: input.app.tool, itemId: input.app.itemId },
      },
    },
  });
});

/**
 * What an MCP app's frame asks of its thread, as data: a view that may not load this module
 * names the request and its input by type alone, and the app that holds the connection runs it
 * with `mcpAppCommand`.
 */
export type McpAppCommand =
  | { readonly type: 'call-tool'; readonly input: McpAppCallToolInput }
  | { readonly type: 'tool-info'; readonly input: McpAppToolInfoInput }
  | { readonly type: 'drawn-call'; readonly input: OrchestrationV2GetTurnItemInput }
  | { readonly type: 'read-resource'; readonly input: McpAppReadResourceInput }
  | { readonly type: 'update-model-context'; readonly input: McpAppUpdateModelContextInput }
  | { readonly type: 'send-message'; readonly input: SendAppMessageInput };

/** What each `McpAppCommand` answers. */
export interface McpAppCommandAnswers {
  readonly 'call-tool': McpAppCallToolResult;
  readonly 'tool-info': McpAppToolInfo;
  readonly 'drawn-call': OrchestrationV2GetTurnItemResult;
  readonly 'read-resource': McpAppReadResourceResult;
  readonly 'update-model-context': void;
  readonly 'send-message': { readonly sequence: number };
}

const runAppCommand = (command: McpAppCommand) => {
  switch (command.type) {
    case 'call-tool':
      return callTool(command.input);
    case 'tool-info':
      return toolInfo(command.input);
    case 'drawn-call':
      return drawnCall(command.input);
    case 'read-resource':
      return readResource(command.input);
    case 'update-model-context':
      return updateModelContext(command.input);
    case 'send-message':
      return sendAppMessage(command.input);
  }
};

/** Runs the request an MCP app's command names, with its input (`McpAppCommand`). */
export const mcpAppCommand = <C extends McpAppCommand>(command: C) =>
  runAppCommand(command) as Effect.Effect<
    McpAppCommandAnswers[C['type']],
    Effect.Error<ReturnType<typeof runAppCommand>>,
    Effect.Services<ReturnType<typeof runAppCommand>>
  >;
