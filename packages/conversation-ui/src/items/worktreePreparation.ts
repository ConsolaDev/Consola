/**
 * A first message's wait for its worktree, as the timeline says it. While the host makes the
 * worktree, the orchestration keeps an item on the waiting run: a command in its own words, though
 * no command runs. It is told by the id only the orchestration gives it, the run's signal
 * (`turnItemIsWorkspacePreparation`, `@consola/conversation/worktrees`'
 * `workspacePreparationTurnItemId`), never by its words, which an agent's command could copy to
 * pass for it. The timeline draws it as one quiet line that says what happened
 * (`WorktreePreparationView`, `items/notices.tsx`), never a `$` command, and announces it in the
 * same words. The composer's setup card says the stages while
 * they last, and the timeline leaves the line out meanwhile where the app says the card shows
 * (`hideWorktreeSetup`, `timeline/rows.ts`). Pure: no I/O.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { turnItemIsWorkspacePreparation } from '@consola/conversation-client/state/turn-item-presentation';

import {
  SETTING_UP_WORDS,
  SETUP_CANCELLED_WORDS,
  SETUP_FAILED_WORDS,
} from '../composer/worktreeSetup.ts';

/** What the line says once the worktree is ready. */
export const WORKTREE_SET_UP_WORDS = 'Set up a worktree';

/** Whether `item` is the host's preparation of a worktree, not a command anything ran. */
export const isWorktreePreparation = (item: OrchestrationV2TurnItem): boolean =>
  item.type === 'command_execution' && turnItemIsWorkspacePreparation(item);

/** What the line says while the preparation stands at `status`. */
export function worktreePreparationWords(status: OrchestrationV2TurnItem['status']): string {
  switch (status) {
    case 'completed':
      return WORKTREE_SET_UP_WORDS;
    case 'failed':
      return SETUP_FAILED_WORDS;
    case 'cancelled':
    case 'interrupted':
      return SETUP_CANCELLED_WORDS;
    case 'idle':
    case 'pending':
    case 'running':
    case 'waiting':
      return SETTING_UP_WORDS;
  }
}
