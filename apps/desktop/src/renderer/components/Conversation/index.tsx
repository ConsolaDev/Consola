import { Component, lazy, Suspense, useEffect } from 'react';
import type { ReactNode } from 'react';
import type { Session } from '../../../shared/workspace';
import { keepConversationsOf } from '../../services/conversationRegistry';
import type { Workspace } from '../../../shared/workspace';
import './styles.css';

/*
 * A session's conversation pane, loaded only when a conversation is shown: its view and its
 * client (`@consola/conversation-ui`, `@consola/conversation-client`, Effect) are most of its
 * weight, so a window of terminal sessions, and the website's demo, never load them.
 */
const ConversationPane = lazy(() => import('./ConversationPane'));

/** What the pane says when its code could not load. */
export const PANE_NOT_LOADED_WORDS = 'The conversation could not be loaded. Restart Consola to try again.';

export function SessionConversationPane({
  session,
}: {
  session: Pick<Session, 'id' | 'claudeSessionId'>;
}) {
  return (
    <PaneBoundary>
      <Suspense fallback={<div className="conversation-pane-loading" />}>
        <ConversationPane session={session} />
      </Suspense>
    </PaneBoundary>
  );
}

/**
 * Lets go of the conversations this window holds for sessions it no longer shows the workspace
 * of: a session deleted, or the window on another workspace (`keepConversationsOf`).
 */
export function useConversationHousekeeping(workspace: Workspace | undefined): void {
  const sessions = workspace?.sessions;
  useEffect(() => {
    keepConversationsOf(
      new Set((sessions ?? []).filter((session) => session.onMachineHost).map((session) => session.id)),
    );
  }, [sessions]);
}

class PaneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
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
