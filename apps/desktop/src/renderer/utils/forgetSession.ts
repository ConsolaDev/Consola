import type { Session, Workspace } from '../../shared/workspace';
import { forgetInfoPanelKeep } from '../stores/infoPanelRoomStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSidePanelStore } from '../stores/sidePanelStore';
import { useTerminalStore } from '../stores/terminalStore';

/**
 * Drop everything this window keeps about a session that no longer exists:
 * its terminal state, its side panel layout (stored one included), the info
 * panel keep made in it, and — if it was on screen — the active selection.
 * Idempotent, and never touches main: the PTY is main's, and so is the
 * session's shell, which main destroys with the session.
 */
export function forgetSessionLocally(session: Pick<Session, 'id' | 'instanceId'>): void {
  useTerminalStore.getState().removeInstance(session.instanceId);
  useSidePanelStore.getState().forgetSession(session.id);
  forgetInfoPanelKeep(session.id);
  if (useNavigationStore.getState().activeSessionId === session.id) {
    useNavigationStore.getState().setActiveSession(null);
  }
}

/**
 * Drop the stored side panel layout of every session in none of
 * `workspaces`: sessions that went while no window was there to hear of it.
 * Only for a full snapshot read from main, never for the empty list the
 * store holds before the first one arrives, or every layout would go. A
 * snapshot that is truly empty drops them all.
 */
export function keepOnlySessionsOf(workspaces: readonly Workspace[]): void {
  const sessionIds = new Set(
    workspaces.flatMap((workspace) => workspace.sessions.map((session) => session.id)),
  );
  useSidePanelStore.getState().keepSessions(sessionIds);
}
