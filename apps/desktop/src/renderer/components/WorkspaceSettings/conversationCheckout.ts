import type { Workspace, WorkspaceUpdates } from '../../../shared/workspace';

/*
 * Where a workspace's new conversations start their work (`Workspace.conversationCheckout`): the
 * current checkout, as before, or a worktree of their own, made by the machine host when the first
 * message is sent. It is only the default the composer's checkout strip starts on: the person
 * still chooses in each empty conversation, and a conversation that has started keeps where it
 * works.
 */

/** The workspace's choice for new conversations. */
export type ConversationCheckoutChoice = 'current' | 'new-worktree';

/** The choices, in the order the setting lists them, with their words. */
export const CONVERSATION_CHECKOUT_CHOICES: ReadonlyArray<{
  readonly choice: ConversationCheckoutChoice;
  readonly label: string;
  readonly hint: string;
}> = [
  {
    choice: 'current',
    label: 'The current checkout',
    hint: 'Conversations work in the session’s own folder, as before.',
  },
  {
    choice: 'new-worktree',
    label: 'A new worktree',
    hint: 'Each conversation gets a worktree of its own, made when you send its first message.',
  },
];

/** The workspace's choice: absent is the current checkout. */
export function conversationCheckoutOf(
  workspace: Pick<Workspace, 'conversationCheckout'>,
): ConversationCheckoutChoice {
  return workspace.conversationCheckout === 'new-worktree' ? 'new-worktree' : 'current';
}

/** The update that makes `choice` the workspace's: the current checkout removes the field. */
export function conversationCheckoutUpdate(choice: ConversationCheckoutChoice): WorkspaceUpdates {
  return { conversationCheckout: choice === 'new-worktree' ? 'new-worktree' : undefined };
}
