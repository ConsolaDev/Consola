import type { ConversationAppHost } from '@consola/conversation-ui';
import type { SessionConversation } from '../../services/sessionConversation';

/** Why an app's link is refused when the page holds no click's activation (t3's words). */
export const LINK_NEEDS_A_CLICK = 'Links open only from a click in the app.';

/**
 * How long after an app's link opens every other link is refused, whatever the page's activation
 * says: as long as conversation-ui's pause between an app's questions (`ASK_COOLDOWN_MS`).
 */
export const LINK_COOLDOWN_MS = 1000;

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
 * app in `LINK_NEEDS_A_CLICK`'s words. One click opens one link, held by two things: the
 * activation, and a pause of `LINK_COOLDOWN_MS` after each open in which this host refuses every
 * other link in the same words. The pause is what makes it certain: Chromium does not always
 * spend the click's activation at once when main refuses the window, so a second link asked for
 * by the same click could otherwise still find it. It opens in the person's default browser
 * whatever "Open links in" says, as t3's app links do: the address goes to `window.open`, whose
 * window main's window-open handler refuses, handing an http or https address to
 * `shell.openExternal` (`window-manager.ts`). Without `openLink` the view refuses every link an
 * app asks for.
 *
 * `now` is the clock the pause is measured on, for tests.
 */
export function appHostOf(
  conversation: Pick<SessionConversation, 'appDocumentUrl' | 'runAppCommand'>,
  now: () => number = () => performance.now(),
): ConversationAppHost {
  let lastOpenedAt: number | undefined;
  return {
    documentUrl: (app) => conversation.appDocumentUrl(app),
    run: conversation.runAppCommand,
    pageOrigin: window.location.origin,
    platform: 'desktop',
    openLink: (url) => {
      if (navigator.userActivation?.isActive !== true) throw new Error(LINK_NEEDS_A_CLICK);
      if (lastOpenedAt !== undefined && now() - lastOpenedAt < LINK_COOLDOWN_MS) {
        throw new Error(LINK_NEEDS_A_CLICK);
      }
      window.open(url, '_blank', 'noopener,noreferrer');
      lastOpenedAt = now();
    },
  };
}
