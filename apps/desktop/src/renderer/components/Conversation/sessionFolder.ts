import { useMemo } from 'react';
import type { ConversationTimelineProps } from '@consola/conversation-ui';
import { tabKind } from '../../sidePanel/tabKinds';
import type { TabFacts } from '../../sidePanel/tabKinds';
import { openFileInChanges } from './openFileChange';

/** What a timeline knows of the session's folder. */
export type SessionFolder = Pick<ConversationTimelineProps, 'workspaceRoot' | 'onOpenFileChange'>;

/**
 * The folder a session works in, for its timelines (its conversation's and its side chats'): paths
 * in a row are shortened against it, and an edit's row offers to open the file in Changes while
 * that tab applies to the session. It is the session's checkout (`checkoutPathForSession`, read
 * into the facts), never the scope's path; none while its worktree is removed.
 */
export function useSessionFolder(facts: TabFacts): SessionFolder {
  const sessionId = facts.session.id;
  const root = facts.checkoutPath;
  const showsChanges = tabKind('changes')?.availability(facts).available === true;
  return useMemo(
    () => ({
      workspaceRoot: root,
      onOpenFileChange:
        root === undefined || !showsChanges
          ? undefined
          : ({ path }) => void openFileInChanges({ sessionId, root, path }),
    }),
    [sessionId, root, showsChanges],
  );
}
