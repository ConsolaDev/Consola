import { createQuickSession, openNewSessionDialog } from '../../utils/sessionActions';
import { NewSessionDialog } from '../Dialogs/NewSessionDialog';
import { NewWorkspaceDialog } from '../Dialogs/NewWorkspaceDialog';
import { CloseTerminalDialog } from '../Dialogs/CloseTerminalDialog';
import { useNewSessionDialogStore } from '../../stores/newSessionDialogStore';
import {
  openNewWorkspaceDialog,
  useNewWorkspaceDialogStore,
} from '../../stores/newWorkspaceDialogStore';
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { Sidebar } from '../Sidebar';
import { SidebarResizeHandle } from '../Sidebar/SidebarResizeHandle';
import { AppHeader } from './AppHeader';
import { WorkspaceRail } from './WorkspaceRail';
import { MainContent } from './MainContent';
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts';
import { useViewingReport } from '../../hooks/useViewingReport';
import { useTheme } from '../../hooks/useTheme';
import { useWindowDropGuard } from '../../hooks/useWindowDropGuard';
import { useKeyboardKeptThroughResize } from '../../hooks/useKeyboardKeptThroughResize';
import { useSettings } from '../../contexts/SettingsContext';
import { useCommandPalette } from '../../contexts/CommandPaletteContext';
import {
  useNavigationStore,
  subscribeToWindowWorkspace,
  subscribeToActivateSession,
  subscribeToShowAutomations,
} from '../../stores/navigationStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useAutomationsStore } from '../../stores/automationsStore';
import { useInboxStore } from '../../stores/inboxStore';
import { Toaster } from '../Toast/Toaster';
import { QuitHint } from '../QuitHint/QuitHint';
import { AutoSettleExplanation } from '../AutoSettle/AutoSettleExplanation';
import { BrowserHost } from '../Browser';
import './styles.css';

export function Layout() {
  const { openSettings } = useSettings();
  const { togglePalette, openPalette } = useCommandPalette();
  const activeWorkspaceId = useNavigationStore((state) => state.activeWorkspaceId);
  const isSidebarHidden = useNavigationStore((state) => state.isSidebarHidden);
  const sidebarWidth = useNavigationStore((state) => state.sidebarWidth);
  const layoutRef = useRef<HTMLDivElement>(null);

  // Either dialog already answers ⌘N; a second press must not start
  // something behind it.
  const isMakingSomething = () =>
    !!useNewSessionDialogStore.getState().destination ||
    !!useNewWorkspaceDialogStore.getState().openedAt;

  // ⌘N starts the next thing there is to start: a session in the open
  // workspace, or, with none open, the workspace itself.
  const handleNewSession = () => {
    if (isMakingSomething()) return;
    if (activeWorkspaceId) void createQuickSession(activeWorkspaceId);
    else openNewWorkspaceDialog();
  };

  useKeyboardShortcuts({
    onNewSession: handleNewSession,
    onNewSessionWithOptions: () => {
      if (isMakingSomething()) return;
      if (activeWorkspaceId) openNewSessionDialog(activeWorkspaceId);
      else openNewWorkspaceDialog();
    },
    onOpenSettings: openSettings,
    onTogglePalette: togglePalette,
    onOpenScopedPalette: openPalette,
  });
  useTheme();
  useViewingReport();
  useWindowDropGuard();
  useKeyboardKeptThroughResize();

  // Terminals report activity for every session, including ones whose pane is
  // not mounted, so the subscription lives here rather than in the pane.
  useEffect(() => useTerminalStore.getState().subscribeToEvents(), []);

  // Inbox snapshots arrive on main's push channel for every github-bound
  // workspace, including ones whose pane is not mounted.
  useEffect(() => useInboxStore.getState().subscribeToEvents(), []);

  // Automation snapshots likewise: the sidebar row reads them while the
  // dashboard is closed.
  useEffect(() => useAutomationsStore.getState().subscribe(), []);

  // Main can drop this window's workspace out from under it, e.g. when it was
  // deleted from another window.
  useEffect(() => subscribeToWindowWorkspace(), []);

  // A notification click can land on a window that is already open.
  useEffect(() => subscribeToActivateSession(), []);

  // So can one about an automation's run: it lands on the dashboard.
  useEffect(() => subscribeToShowAutomations(), []);

  // The sidebar and the header strip above it both read this variable, so
  // the two cannot drift apart. It goes on the root as a style prop rather
  // than from an effect so a persisted width paints on the first frame.
  const layoutStyle = { '--sidebar-width': `${sidebarWidth}px` } as CSSProperties;

  return (
    <div
      ref={layoutRef}
      className={`layout ${isSidebarHidden ? 'sidebar-hidden' : ''}`}
      style={layoutStyle}
    >
      <NewSessionDialog />
      <NewWorkspaceDialog />
      <CloseTerminalDialog />
      <AutoSettleExplanation />
      <Toaster />
      <QuitHint />
      <AppHeader />
      <WorkspaceRail />
      <Sidebar />
      {!isSidebarHidden && <SidebarResizeHandle layoutRef={layoutRef} />}
      <main className="content-area">
        <MainContent />
      </main>
      {/* After main, never inside it: pages are drawn over the browser panel's
          slot from here, so no view change can move or unmount them. */}
      <BrowserHost />
    </div>
  );
}
