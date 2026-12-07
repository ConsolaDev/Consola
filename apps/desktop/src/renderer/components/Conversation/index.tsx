import { Component, lazy, Suspense, useEffect } from 'react';
import type { ReactNode } from 'react';
import type { Session } from '../../../shared/workspace';
import { keepConversationsOf, keepSessionsOf } from '../../services/conversationRegistry';
import type { SessionSubagents } from '../../hooks/useHeldSubagents';
import type { SessionRunning } from '../../hooks/useHeldRunning';
import type { TabFacts } from '../../sidePanel/tabKinds';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import type { Workspace } from '../../../shared/workspace';
import './styles.css';

/*
 * A session's conversation pane, loaded only when a conversation is shown: its view and its
 * client (`@consola/conversation-ui`, `@consola/conversation-client`, Effect) are most of its
 * weight, so a window of terminal sessions never loads them. The website's demo loads the view
 * only, over recorded threads: its build puts a stand-in in place of the client's connection
 * (`services/sessionConversation.ts`; `apps/website/vite.config.mjs`).
 */
const ConversationPane = lazy(() => import('./ConversationPane'));
/** The session's side chats (CON-262), in the side panel: loaded as the pane is, when shown. */
const SideChatsPane = lazy(() => import('./SideChatsPane'));
/** The rows of the info panel's Lineage section, which draw the view's avatars. */
const SubagentRows = lazy(() => import('./SubagentRows'));
/** The rows of the info panel's Background section, which draw the view's clock. */
const RunningRows = lazy(() => import('./RunningRows'));

/** What the pane says when its code could not load. */
export const PANE_NOT_LOADED_WORDS =
  'The conversation could not be loaded. Restart Consola to try again.';

export function SessionConversationPane({ facts }: { facts: TabFacts }) {
  return (
    <PaneBoundary>
      <Suspense fallback={<div className="conversation-pane-loading" />}>
        <ConversationPane facts={facts} />
      </Suspense>
    </PaneBoundary>
  );
}

/** The session's side chats, for the side panel's Side chats tab. */
export function SessionSideChatsPane({ facts }: { facts: TabFacts }) {
  return (
    <PaneBoundary>
      <Suspense fallback={<div className="conversation-pane-loading" />}>
        <SideChatsPane facts={facts} />
      </Suspense>
    </PaneBoundary>
  );
}

/** The rows of the info panel's Lineage section. */
export function SessionSubagentRows(props: { session: Session; subagents: SessionSubagents }) {
  return (
    <PaneBoundary>
      <Suspense fallback={null}>
        <SubagentRows {...props} />
      </Suspense>
    </PaneBoundary>
  );
}

/** The rows of the info panel's Background section. */
export function SessionRunningRows(props: { session: Session; running: SessionRunning }) {
  return (
    <PaneBoundary>
      <Suspense fallback={null}>
        <RunningRows {...props} />
      </Suspense>
    </PaneBoundary>
  );
}

/** The ids of the conversation sessions among these. */
const conversationIds = (sessions: readonly Session[]): Set<string> =>
  new Set(sessions.filter((session) => session.onMachineHost).map((session) => session.id));

/**
 * Lets go of the conversations this window holds for sessions it no longer shows the workspace
 * of: a session deleted, or the window on another workspace (`keepConversationsOf`). What is kept
 * per session beside them (a composer's draft) goes only once its session is gone from every
 * workspace (`keepSessionsOf`), read from the store as it changes, so the window's layout does
 * not render again for another workspace's change.
 */
export function useConversationHousekeeping(workspace: Workspace | undefined): void {
  const sessions = workspace?.sessions;
  useEffect(() => {
    keepConversationsOf(conversationIds(sessions ?? []));
  }, [sessions]);
  useEffect(() => {
    const keep = (workspaces: readonly Workspace[]) =>
      keepSessionsOf(conversationIds(workspaces.flatMap((candidate) => candidate.sessions)));
    keep(useWorkspaceStore.getState().workspaces);
    return useWorkspaceStore.subscribe((state, previous) => {
      if (state.workspaces !== previous.workspaces) keep(state.workspaces);
    });
  }, []);
}

class PaneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    console.error('The conversation pane failed:', error);
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return (
        <p className="conversation-notice" role="alert">
          {PANE_NOT_LOADED_WORDS}
        </p>
      );
    }
    return this.props.children;
  }
}
