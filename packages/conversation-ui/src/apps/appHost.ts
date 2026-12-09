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
 *     // Called only while the app's frame holds the page's focus; opens only on the click's
 *     // activation, as t3's chat does.
 *     openLink: (url) => {
 *       if (!navigator.userActivation.isActive) {
 *         throw new Error('Links open only from a click in the app.');
 *       }
 *       window.open(url, '_blank', 'noopener,noreferrer');
 *     },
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
  /**
   * Opens a link an app asked to open (`ui/open-link`, an http or https address), apart from the
   * page, as t3's chat does: no question is put to the person. The view calls it only while the
   * app's frame holds the page's focus, which it does once the person clicked in the app. It opens
   * the link only while the page holds the transient user activation that click gave
   * (`navigator.userActivation.isActive`, which the view may not read), and otherwise throws with
   * its reason, which the app is told. Without it, apps open no link.
   */
  readonly openLink?: ((url: string) => void) | undefined;
  /** What the app is told its host runs on. By default, the web. */
  readonly platform?: 'web' | 'desktop' | undefined;
  /** The version the app is told its host is. */
  readonly hostVersion?: string | undefined;
}
