import { browserBridge } from '../services/browserBridge';
import { usePreferencesStore } from './preferencesStore';
import { useSidePanelStore } from './sidePanelStore';

/**
 * An agent opened a tab with `consola_browser_open` and did not ask to keep it
 * behind, as t3code's auto-show floating preview has it. Main says so on the
 * push that adds the tab (`BrowserSnapshotMessage.reveal`), and only to the
 * window holding the session's workspace.
 *
 * While the person's "Show the browser when an agent opens a page" is on
 * (`Preferences.autoShowBrowser`, read now), the tab becomes the one the
 * session's browser shows (`activate`, which main never takes for the
 * person's input on it), and then that session's side panel shows its Browser
 * tab in front (`showKind`). Nothing asks for the keyboard and nothing is
 * focused, so it stays where the person left it, and no other session's panel
 * moves. Off, nothing happens: the tab stays behind the one showing, as it
 * opened.
 */
export function revealAgentTab(sessionId: string, tabId: string): void {
  if (!usePreferencesStore.getState().autoShowBrowser) return;
  // The tab first, so the panel comes forward on it rather than on the one it replaces.
  browserBridge
    .activate(tabId)
    .then(() => useSidePanelStore.getState().showKind(sessionId, 'browser'))
    .catch((error: unknown) => {
      console.error('Could not show the tab an agent opened.', error);
    });
}
