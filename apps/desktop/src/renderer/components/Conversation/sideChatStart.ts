import type { SessionConversation } from '../../services/sessionConversation';
import { useSidePanelStore } from '../../stores/sidePanelStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

/**
 * Starts a side chat of a session's conversation (`/side`, `/btw`) and, once
 * the host has started it, brings the Side chats tab forward in that
 * session's side panel. The session is named before the start is awaited,
 * because the person may move to another session while the host answers:
 * the tab still opens in the session the side chat belongs to, and nowhere
 * else. A session deleted meanwhile gets no tab, so it leaves no layout
 * behind, in memory or stored.
 */
export async function startSideChatIn(
  sessionId: string,
  conversation: Pick<SessionConversation, 'startSideChat'>,
  input: Parameters<SessionConversation['startSideChat']>[0],
): Promise<Awaited<ReturnType<SessionConversation['startSideChat']>>> {
  const started = await conversation.startSideChat(input);
  if (started.started && sessionExists(sessionId)) {
    useSidePanelStore.getState().openKind(sessionId, 'side-chats');
  }
  return started;
}

function sessionExists(sessionId: string): boolean {
  return useWorkspaceStore
    .getState()
    .workspaces.some((workspace) => workspace.sessions.some((session) => session.id === sessionId));
}
