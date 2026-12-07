import type { ConversationAppHost } from '@consola/conversation-ui';
import type { SessionConversation } from '../../services/sessionConversation';

/** Why an app's link is refused when the page holds no click's activation (t3's words). */
export const LINK_NEEDS_A_CLICK = 'Links open only from a click in the app.';

/**
 * What the timeline draws MCP apps with: each app's document from main's address for this window
 * and session, asked anew each time its frame opens, its commands run through the conversation,
 * and the page's own origin (the app reads it as its host's), which no document is served on.
 *
 * A link an app asks to open (`ui/open-link`, http or https alone, which the bridge checks) asks
 * the person nothing, as in t3's chat, and opens only from a click in the app. The view calls
 * `openLink` only while the app's frame holds the page's focus; this opens the link only while the
 * page holds the transient user activation that click gave (`navigator.userActivation.isActive`,
 * which a click in the frame gives the page too), and otherwise throws, so the view refuses the
 * app in `LINK_NEEDS_A_CLICK`'s words. Opening consumes the activation, so one click opens one
 * link. It opens in the person's default browser whatever "Open links in" says, as t3's app links
 * do: the address goes to `window.open`, whose window main's window-open handler refuses, handing
 * an http or https address to `shell.openExternal` (`window-manager.ts`). Without `openLink` the
 * view refuses every link an app asks for.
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
      if (navigator.userActivation?.isActive !== true) throw new Error(LINK_NEEDS_A_CLICK);
      window.open(url, '_blank', 'noopener,noreferrer');
    },
  };
}
