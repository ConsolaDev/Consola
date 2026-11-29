/**
 * What the embedding app gives the view to draw MCP apps (42.42, CON-210): where an app's saved
 * document is served, and a runner for what the app asks of its thread. The view opens no
 * connection: it names each request as data (`conversation-client`'s `McpAppCommand`, imported as
 * a type, since its module reaches the socket client), and the app that holds the connection runs
 * it with `mcpAppCommand` through its conversation's `command`, so an ended conversation sends
 * nothing:
 *
 *   const appHost: ConversationAppHost = {
 *     documentUrl: (app) => `consola-app://${sessionId}/${app.attachmentId}`,
 *     run: (command) => runtime.runPromise(conversation.command(mcpAppCommand(command))),
 *     pageOrigin: window.location.origin,
 *     openLink: (url) => openApart(url),
 *   };
 */
import type { McpAppReference } from '@consola/conversation/mcpApp';
import type {
  McpAppCommand,
  McpAppCommandAnswers,
} from '@consola/conversation-client/state/mcp-apps';

/** Runs one of an app's commands on the conversation's host, and answers what it answered. */
export type McpAppCommandRunner = <C extends McpAppCommand>(
  command: C,
) => Promise<McpAppCommandAnswers[C['type']]>;

export interface ConversationAppHost {
  /**
   * Where the app's saved document is served (`mcpAppDocumentResponse` answers it): desktop
   * main's protocol (42.43) or the session gateway's app origin (42.45), never the page's origin.
   * Undefined, or an address the view refuses (`appDocumentAddress`), and the tool is drawn as a
   * plain row. Asked once each time an app's frame opens. A new host (another object) is asked
   * again by every row that shows no app, still asking or a plain row for want of a document, so
   * an embedding app whose documents become available (an ended session's record sealed) hands
   * in a new host then; an app already drawn is never reloaded for one.
   */
  readonly documentUrl: (app: McpAppReference) => string | undefined | Promise<string | undefined>;
  /** Runs the app's commands: its tool calls, reads, context and messages. */
  readonly run: McpAppCommandRunner;
  /** The page's own origin, which the app reads as its host's (the document link's `origin`). */
  readonly pageOrigin: string;
  /** Opens a link the person let an app open, apart from the page. Without it, apps open none. */
  readonly openLink?: ((url: string) => void) | undefined;
  /** What the app is told its host runs on. By default, the web. */
  readonly platform?: 'web' | 'desktop' | undefined;
  /** The version the app is told its host is. */
  readonly hostVersion?: string | undefined;
}
