import type { ConversationAppHost } from '@consola/conversation-ui';
import type { SessionConversation } from '../../services/sessionConversation';

/**
 * What the timeline draws MCP apps with: each app's document from main's address for this window
 * and session, asked anew each time its frame opens, its commands run through the conversation,
 * and the page's own origin (the app reads it as its host's), which no document is served on.
 *
 * A link the person let an app open (the frame asks first, naming its host and showing the whole
 * address; the bridge takes only http and https) opens in their own browser, as the
 * conversation's own links do: the address goes to `window.open`, whose window main's window-open
 * handler refuses, handing an http or https address to `shell.openExternal` (`window-manager.ts`).
 * Without `openLink` the view refuses every link an app asks for, and its button does nothing.
 */
export function appHostOf(
  conversation: Pick<SessionConversation, 'appDocumentUrl' | 'runAppCommand'>,
): ConversationAppHost {
  return {
    documentUrl: (app) => conversation.appDocumentUrl(app),
    run: conversation.runAppCommand,
    pageOrigin: window.location.origin,
    platform: 'desktop',
    openLink: (url) => {
      window.open(url, '_blank');
    },
  };
}
