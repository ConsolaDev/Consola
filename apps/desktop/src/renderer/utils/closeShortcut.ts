import { isCloseShortcut as isClose } from '../../shared/shortcuts';
import type { GroupId, TabId } from '../sidePanel/layout';
import { chordOf, PLATFORM } from './platform';

/**
 * ⌘W closes the nearest thing on screen, never the window and never a session.
 *
 * The window moved to ⇧⌘W (main/index.ts): with one window open, closing it
 * reads as quitting. A session is not on the list either: closing one stops
 * its terminal and its conversation, far too much for a reflex. A side panel
 * tab is: a terminal's ends its shell, and asks first when something runs.
 *
 * macOS only. Elsewhere the chord would be Ctrl+W, which the terminal needs:
 * it is delete-word-backwards in every shell and in Claude's composer.
 */
export function isCloseShortcut(event: KeyboardEvent): boolean {
  return isClose(chordOf(event), PLATFORM);
}

export type CloseTarget =
  | 'overlay'
  | 'browser-tab'
  | 'preview-tab'
  | { sidePanelTab: TabId; groupId: GroupId };

/**
 * Where the keyboard was when ⌘W was pressed: in a page (main forwards the
 * chord with the tab it bound the page to, or null before it has), in the
 * browser panel's own controls, in a group of the side panel (and whether
 * in its Files tab, where previews show), or anywhere else.
 */
export type KeyboardPlace =
  | { in: 'page'; tabId: string | null }
  | { in: 'browser-panel' }
  | { in: 'side-panel'; groupId: GroupId; filesTab: boolean }
  | { in: 'elsewhere' };

export interface CloseState {
  overlay: string | null;
  activeSessionId: string | null;
  activePreviewTabId: string | null;
  /** The browser tab showing beside the session, while its panel is on screen. */
  shownBrowserTabId: string | null;
  /**
   * The groups of the session's side panel on screen, each with its front
   * tab, in document order: none while the side panel is hidden, only the
   * maximized one while one is.
   */
  sidePanelGroups: ReadonlyArray<{ id: GroupId; active: TabId | null }>;
  /** The group of that side panel the person last pressed in this run, if any. */
  pressedGroupId: GroupId | null;
  /**
   * A modal dialog is open (Settings, the palette, a confirmation, a
   * terminal's close question), which holds the keyboard whatever lies
   * behind it.
   */
  modalOpen: boolean;
  keyboard: KeyboardPlace;
}

/**
 * What ⌘W would close right now, front to back.
 *
 * 1. The Inbox or Automations, which lies over the session pane.
 *    Otherwise nothing while a modal dialog is open: what lies behind it is
 *    not the nearest thing, and the dialog keeps ⌘W from reaching it, a
 *    page's forwarded ⌘W included.
 * 2. With the keyboard in the browser, in a page or in the panel's toolbar
 *    or tab strip, the web page tab showing. The panel itself never closes
 *    this way, and with the keyboard in it and no page tab left, ⌘W closes
 *    nothing: closing a run of pages must not run on into another tab.
 * 3. With the keyboard in the Files tab and a preview open, the preview.
 * 4. With the side panel open, the front tab of the group the keyboard is
 *    in, else of the group the person last pressed in, else of the first
 *    group on screen. A terminal's tab asks first when something runs in it
 *    (`closeSidePanelTabs`).
 * 5. Otherwise nothing, and never the session or the window.
 */
export function closeTarget(state: CloseState): CloseTarget | null {
  if (state.overlay !== null) return 'overlay';
  if (state.activeSessionId === null || state.modalOpen) return null;
  const { keyboard } = state;
  if (keyboardIsOnShownTab(keyboard, state.shownBrowserTabId)) return 'browser-tab';
  if (keyboard.in === 'browser-panel') return null;
  if (keyboard.in === 'side-panel' && keyboard.filesTab && state.activePreviewTabId !== null) {
    return 'preview-tab';
  }
  const groups = state.sidePanelGroups;
  const group =
    (keyboard.in === 'side-panel'
      ? groups.find((each) => each.id === keyboard.groupId)
      : undefined) ??
    groups.find((each) => each.id === state.pressedGroupId) ??
    groups[0];
  if (!group || group.active === null) return null;
  return { sidePanelTab: group.active, groupId: group.id };
}

/**
 * A page out of sight cannot hold the keyboard (it is `display: none`, or
 * `inert` while an agent reads it), so a page key names the shown tab; one
 * that names another tab is about no browser beside the session.
 */
function keyboardIsOnShownTab(keyboard: KeyboardPlace, shown: string | null): boolean {
  if (shown === null) return false;
  if (keyboard.in === 'browser-panel') return true;
  return keyboard.in === 'page' && (keyboard.tabId === null || keyboard.tabId === shown);
}
