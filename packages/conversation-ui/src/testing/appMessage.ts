/**
 * How the MCP app's browser test has the app host's fixture message sent (`hostSession.ts`'s third
 * host): when the test asks, through the config's `sendAppMessage` command, never in the global
 * setup. The host lets an agent's session go two minutes after its turn ends (the orchestration's
 * idle release), and the app's call goes through that session, so a message sent minutes before
 * the test, as the setup is, leaves the app nothing to call once the suite runs long. The global
 * setup and the config load apart, each with its own copy of every module, so the sender waits on
 * `globalThis`, the one object both reach, as `appDocumentRegistry.ts`' server does.
 */

declare global {
  /** Sends the app host's fixture message, while the global setup has that host. */
  var __conversationUiSendAppMessage: (() => Promise<void>) | undefined;
}

/** Leaves `send` for the config's command (the global setup), or takes it away (`undefined`). */
export function holdAppMessageSender(send: (() => Promise<void>) | undefined): void {
  globalThis.__conversationUiSendAppMessage = send;
}

/** Sends the app host's fixture message, and answers once the host has taken it. */
export function sendAppMessage(): Promise<void> {
  const send = globalThis.__conversationUiSendAppMessage;
  if (send === undefined) throw new Error("The MCP app's replay host is not running.");
  return send();
}
