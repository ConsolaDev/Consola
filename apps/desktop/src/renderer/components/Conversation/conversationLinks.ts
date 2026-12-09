import type { ConversationLinkMenu, LinkClick } from '@consola/conversation-ui';
import { linkTargetFor } from '../../../shared/browser';
import { browserBridge } from '../../services/browserBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { useSidePanelStore } from '../../stores/sidePanelStore';

/**
 * A plain click on a web link in a session's conversation (`onOpenLink`: a message's link, a
 * refused image's, a search result's), by the person's choice (`Preferences.linkTarget`) and the
 * click (`linkTargetFor`: ⌘, Ctrl, Shift, Alt or a middle-click sends it to the default browser
 * either way), as a terminal's links follow it (`terminalLinks.ts`). The choice is read at the
 * click, so a change in Settings applies to links already on screen.
 *
 * Consola: the session's Browser tab opens at once and main opens the address in a page there
 * (a refused address leaves the browser as it was); true, so the view stops the anchor's own
 * opening. Otherwise false, and the anchor opens apart (`target="_blank"`), which main's
 * window-open handler hands to the person's default browser (`shell.openExternal`). An MCP app's
 * links never come here: they always open in the default browser (`appHost.ts`).
 */
export function openConversationLink(sessionId: string, url: string, click: LinkClick): boolean {
  const { linkTarget } = usePreferencesStore.getState();
  if (linkTargetFor(url, linkTarget, click) !== 'consola') return false;
  openInBrowserTab(sessionId, url);
  return true;
}

/**
 * Opens `url` in the session's Browser tab: the tab comes forward at once and main opens the
 * address in a page there (a refused address leaves the browser as it was, and is logged).
 */
function openInBrowserTab(sessionId: string, url: string): void {
  useSidePanelStore.getState().openKind(sessionId, 'browser');
  browserBridge.open(sessionId, url).catch((error: unknown) => {
    console.error('Could not open a conversation link in the browser.', error);
  });
}

/**
 * The menu a web link in a session's conversation opens (a right-click, or the menu key or
 * Shift+F10 on it), as t3's chat offers it: "Open in integrated browser" opens it in the session's
 * Browser tab and "Open in system browser" in the person's default browser, whatever "Open links
 * in" says, since the person chose where. The default browser gets it as an anchor's own opening
 * does: `window.open` with the address, whose window main's window-open handler refuses, handing it
 * to `shell.openExternal` (`window-manager.ts`). The menu's "Copy Link" is the view's own.
 */
export function conversationLinkMenu(sessionId: string): ConversationLinkMenu {
  return {
    openInApp: (url) => openInBrowserTab(sessionId, url),
    openInSystem: (url) => {
      window.open(url, '_blank', 'noopener,noreferrer');
    },
  };
}

/** The `onOpenLink` a session's conversation timeline takes. */
export function conversationLinkHandler(
  sessionId: string,
): (url: string, click: LinkClick) => boolean {
  return (url, click) => openConversationLink(sessionId, url, click);
}
