import { isNewShellShortcut, isShellShortcut } from '../utils/shellShortcut';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { useEffect } from 'react';
import { useNavigationStore } from '../stores/navigationStore';
import { useSettingsStore } from '../stores/settingsStore';
import { usePreviewTabStore } from '../stores/previewTabStore';
import { useBrowserSlotStore } from '../stores/browserSlotStore';
import { useBrowserStore } from '../stores/browserStore';
import { requestBrowserPanelFocus } from '../stores/browserPanelFocusStore';
import { closeTarget, isCloseShortcut } from '../utils/closeShortcut';
import type { KeyboardPlace } from '../utils/closeShortcut';
import {
  currentTabFacts,
  openNewTabOnScreen,
  pressShortcutOnScreen,
  toggleInfoPanelOnScreen,
  toggleSidePanelOnScreen,
} from '../utils/sidePanelActions';
import { visibleGroups } from '../sidePanel/layout';
import { layoutOf, useSidePanelStore } from '../stores/sidePanelStore';
import { closeQuestionShown } from '../stores/terminalCloseStore';
import { closeSidePanelTabs } from '../components/SidePanel/closeTabs';
import { keyboardAfterClose, keyboardInTab } from '../components/SidePanel/keyboardAfterClose';
import { pressedGroupOf } from '../components/SidePanel/pressedGroup';
import { isInfoPanelShortcut } from '../utils/infoPanelShortcut';
import { openFolderOnScreen } from '../utils/openInActions';
import { isOpenInShortcut } from '../utils/openInShortcut';
import { isSidePanelShortcut } from '../utils/sidePanelShortcut';
import {
  isBrowserShortcut,
  isCommandPaletteShortcut,
  isSidebarShortcut,
  isWorkingShelfShortcut,
  matchScopeShortcut,
  matchWorkspaceShortcut,
} from '../utils/platform';
import { windowBridge } from '../services/windowBridge';
import { browserBridge } from '../services/browserBridge';
import { handleBrowserAction } from '../components/Browser/handleBrowserAction';
import { visibleTabId } from '../components/Browser/browserView';
import type { PaletteScope } from '../components/CommandPalette/types';

interface UseKeyboardShortcutsOptions {
  onNewSession?: () => void;
  onNewSessionWithOptions?: () => void;
  onOpenSettings?: () => void;
  onTogglePalette?: () => void;
  onOpenScopedPalette?: (scope: PaletteScope) => void;
}

/** Jumps to the workspace at `index` on the rail. False when there is none. */
function switchToWorkspaceAt(index: number, repeat: boolean): boolean {
  const workspace = useWorkspaceStore.getState().workspaces[index];
  if (!workspace) return false;
  if (!repeat) void useNavigationStore.getState().setActiveWorkspace(workspace.id);
  return true;
}

/**
 * The app's global shortcuts.
 *
 * One listener owns them all, mounted once from the layout. It sits on
 * `window` in the bubble phase, which reaches it even while the terminal has
 * focus: xterm handles keys on its own textarea and, with `cancelEvents` off,
 * never stops them propagating.
 */
export function useKeyboardShortcuts(options: UseKeyboardShortcutsOptions = {}) {
  const toggleSidebar = useNavigationStore((state) => state.toggleSidebar);
  const cycleTheme = useSettingsStore((state) => state.cycleTheme);
  const {
    onNewSession,
    onNewSessionWithOptions,
    onOpenSettings,
    onTogglePalette,
    onOpenScopedPalette,
  } = options;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const workspaceIndex = matchWorkspaceShortcut(event);
      if (workspaceIndex !== null) {
        if (switchToWorkspaceAt(workspaceIndex, event.repeat)) event.preventDefault();
        return;
      }

      // Checked first, and via its own predicate: the palette chord differs
      // per platform because a bare Ctrl+letter would reach the PTY instead.
      if (isCommandPaletteShortcut(event)) {
        event.preventDefault();
        onTogglePalette?.();
        return;
      }

      // The scoped chords open rather than toggle: pressing one while the
      // palette is up should re-aim it, not dismiss it.
      const scope = matchScopeShortcut(event);
      if (scope) {
        event.preventDefault();
        onOpenScopedPalette?.(scope);
        return;
      }

      // Shows or hides the Working shelf: the one chord for the shelf that
      // starts collapsed.
      if (isWorkingShelfShortcut(event)) {
        event.preventDefault();
        if (!event.repeat) useSettingsStore.getState().toggleSidebarShelf('working');
        return;
      }

      // ⇧⌘L: the Browser tab, as a kind's header button does. The key is
      // taken even where it does nothing: with no session on screen, or
      // under the Inbox or Automations.
      if (isBrowserShortcut(event)) {
        event.preventDefault();
        if (!event.repeat && !sidePanelHeld()) pressShortcutOnScreen('browser');
        return;
      }

      // Shows or hides the side panel beside the session on screen.
      if (isSidePanelShortcut(event)) {
        event.preventDefault();
        if (!event.repeat && !sidePanelHeld()) toggleSidePanelOnScreen();
        return;
      }

      // Shows or hides the info panel beside the session on screen.
      if (isInfoPanelShortcut(event)) {
        event.preventDefault();
        if (!event.repeat) toggleInfoPanelOnScreen();
        return;
      }

      // ⌘O opens the session's folder in the favourite app; held, once.
      if (isOpenInShortcut(event)) {
        event.preventDefault();
        if (!event.repeat) openFolderOnScreen();
        return;
      }

      // Ctrl+` : the Terminal tab, as its header button does: the session's
      // last used terminal, else a new one. Held, it acts once, rather than
      // showing and hiding the side panel on every repeat.
      if (isShellShortcut(event)) {
        if (event.repeat || sidePanelHeld() || pressShortcutOnScreen('terminal')) {
          event.preventDefault();
        }
        return;
      }

      // Ctrl+Shift+` : a new terminal, beside the last used. Held, one.
      if (isNewShellShortcut(event)) {
        if (event.repeat || sidePanelHeld() || openNewTabOnScreen('terminal')) {
          event.preventDefault();
        }
        return;
      }

      // ⌘W closes the nearest thing on screen; held, it closes one.
      if (isCloseShortcut(event)) {
        event.preventDefault();
        if (!event.repeat) closeNearest(keyboardPlaceOf(document.activeElement));
        return;
      }

      const isMod = event.metaKey || event.ctrlKey;

      // Cmd/Ctrl + \ : Toggle sidebar
      if (isSidebarShortcut(event)) {
        event.preventDefault();
        toggleSidebar();
        return;
      }

      // Keep window creation available on Cmd/Ctrl + Alt + N.
      if (isMod && event.altKey && !event.shiftKey && event.code === 'KeyN') {
        event.preventDefault();
        if (!event.repeat) void windowBridge.openWindow(null);
        return;
      }

      // Cmd/Ctrl + N starts immediately; adding Shift opens session options.
      if (isMod && !event.altKey && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        if (!event.repeat) {
          if (event.shiftKey) onNewSessionWithOptions?.();
          else onNewSession?.();
        }
        return;
      }

      // Cmd/Ctrl + , : Open settings
      if (isMod && event.key === ',') {
        event.preventDefault();
        onOpenSettings?.();
        return;
      }

      // Cmd/Ctrl + Shift + T : Toggle theme
      if (isMod && event.shiftKey && event.key === 't') {
        event.preventDefault();
        cycleTheme();
        return;
      }

      // Cmd/Ctrl + Shift + E : the Files tab, as its header button does.
      // With Shift held, `key` is the capital.
      if (isMod && event.shiftKey && event.key.toLowerCase() === 'e') {
        event.preventDefault();
        if (!event.repeat && !sidePanelHeld()) pressShortcutOnScreen('files');
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    // A chord pressed inside a page never reaches the listener above: a
    // focused `<webview>` keeps its keys. Main takes the app's chords from the
    // page and sends them here, to run the same actions. Whatever is not an
    // app chord is one of the browser's own, which `handleBrowserAction` owns.
    const stopForwarded = browserBridge.onShortcut(({ tabId, action }) => {
      switch (action.kind) {
        case 'workspace':
          switchToWorkspaceAt(action.index, false);
          return;
        case 'command-palette':
          onTogglePalette?.();
          return;
        case 'scoped-palette':
          onOpenScopedPalette?.(action.scope);
          return;
        case 'sidebar':
          toggleSidebar();
          return;
        case 'terminal':
          if (!sidePanelHeld()) pressShortcutOnScreen('terminal');
          return;
        case 'new-terminal':
          if (!sidePanelHeld()) openNewTabOnScreen('terminal');
          return;
        case 'browser':
          if (!sidePanelHeld()) pressShortcutOnScreen('browser');
          return;
        case 'side-panel':
          if (!sidePanelHeld()) toggleSidePanelOnScreen();
          return;
        case 'info-panel':
          toggleInfoPanelOnScreen();
          return;
        case 'open-in':
          openFolderOnScreen();
          return;
        // Main sends a held ⌘W once, so this is one press.
        case 'close':
          closeNearest({ in: 'page', tabId });
          return;
        default:
          handleBrowserAction(tabId, action);
      }
    });

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      stopForwarded();
    };
  }, [
    toggleSidebar,
    cycleTheme,
    onNewSession,
    onNewSessionWithOptions,
    onOpenSettings,
    onTogglePalette,
    onOpenScopedPalette,
  ]);
}

/**
 * Whether the side panel's chords (its toggle, Terminal, a new terminal,
 * Files, Browser) do nothing, though their keys are still taken: while a
 * terminal's close question is up, a tab they made, showed or hid could slip
 * into the close it asks about, or out of it.
 */
function sidePanelHeld(): boolean {
  return closeQuestionShown();
}

/**
 * The browser's own controls: the panel (toolbar, tab strip, find bar), what
 * is drawn over a page (a sign-in, an error), and the toolbar's menu, which is
 * portalled out of the panel and marked instead. A page's own keys never
 * reach this document: main forwards them, and says so.
 */
const BROWSER_CONTROLS = '.browser-panel, .browser-host, [data-browser-control]';

/**
 * Where the keyboard is, for a ⌘W this document heard itself: the browser's
 * controls, a group of the side panel (and whether its Files tab, where
 * previews show), or anywhere else.
 */
function keyboardPlaceOf(focused: Element | null): KeyboardPlace {
  if (focused?.closest(BROWSER_CONTROLS)) return { in: 'browser-panel' };
  const groupId = focused?.closest<HTMLElement>('.side-panel-group[data-group-id]')?.dataset
    .groupId;
  if (focused && groupId) {
    return { in: 'side-panel', groupId, filesTab: !!focused.closest('[data-tab-kind="files"]') };
  }
  return { in: 'elsewhere' };
}

/**
 * A dialog open over the window: Radix marks each one's content while it is
 * open (Settings, the palette, New session, every confirmation, the image
 * viewer, a terminal's close question), and a popover's too, which holds the
 * keyboard while open. An app's own question drawn in the conversation is
 * an `alertdialog` with no such mark, and is no dialog over the window.
 */
const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

function dialogOpen(): boolean {
  return document.querySelector(OPEN_DIALOG) !== null;
}

/**
 * Close whatever `closeTarget` names, if anything. Nothing while a terminal's
 * close question is up: that question is the person's to answer first.
 */
function closeNearest(keyboard: KeyboardPlace): void {
  if (closeQuestionShown()) return;
  const navigation = useNavigationStore.getState();
  const preview = usePreviewTabStore.getState();
  const shownBrowserTabId = visibleTabId(
    useBrowserSlotStore.getState().sessionId,
    useBrowserStore.getState().snapshots,
  );
  const sessionId = navigation.overlay === null ? navigation.activeSessionId : null;
  const target = closeTarget({
    overlay: navigation.overlay,
    activeSessionId: navigation.activeSessionId,
    activePreviewTabId: preview.activeTabId,
    shownBrowserTabId,
    sidePanelGroups:
      sessionId === null ? [] : visibleGroups(layoutOf(useSidePanelStore.getState(), sessionId)),
    pressedGroupId: sessionId === null ? null : pressedGroupOf(sessionId),
    modalOpen: dialogOpen(),
    keyboard,
  });
  if (target !== null && typeof target === 'object') {
    closeSidePanelTabOnScreen(target.groupId, target.sidePanelTab);
    return;
  }
  // Leaving the overlay returns to the session it lay over, exactly as
  // clicking that session's row does.
  if (target === 'overlay') navigation.setActiveSession(navigation.activeSessionId);
  else if (target === 'browser-tab' && shownBrowserTabId) {
    // What the tab's close button does. The keyboard was in the browser and
    // stays there, so a second ⌘W closes the next tab.
    requestBrowserPanelFocus();
    browserBridge
      .close(shownBrowserTabId)
      .catch((error: unknown) => console.warn('In-app browser action failed:', error));
  } else if (target === 'preview-tab' && preview.activeTabId) preview.closeTab(preview.activeTabId);
}

/**
 * ⌘W's close of a side panel tab, the way its ✕ closes it: a terminal's asks
 * first when something runs. The keyboard stays where it was, unless it was
 * in the tab that closes, when it goes to the tab now in front, else to the
 * conversation (`keyboardAfterClose`).
 */
function closeSidePanelTabOnScreen(groupId: string, tab: string): void {
  const facts = currentTabFacts();
  if (!facts) return;
  const trigger = document.querySelector<HTMLElement>(
    `.side-panel-group[data-group-id="${CSS.escape(groupId)}"] .side-panel-tab-trigger[data-tab="${CSS.escape(tab)}"]`,
  );
  void closeSidePanelTabs({
    facts,
    groupId,
    tabs: tab,
    keyboard: {
      handOn: trigger && keyboardInTab(trigger) ? keyboardAfterClose(trigger) : null,
      before: document.activeElement,
    },
  });
}
