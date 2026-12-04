import type { ConversationCheckoutOptions } from '../../shared/machineConversation';
import type { Workspace } from '../../shared/workspace';

/**
 * Where an empty conversation may start its work, for the composer's checkout strip
 * (`conversation:checkout-options`): main's answer, from its own records and git.
 */

/** The workspace's choice for new conversations: a new worktree, or (absent) the current checkout. */
export function defaultCheckoutChoice(
  workspace: Pick<Workspace, 'conversationCheckout'> | undefined,
): ConversationCheckoutOptions['defaultChoice'] {
  return workspace?.conversationCheckout === 'new-worktree' ? 'new-worktree' : 'current';
}

/** Options that offer nothing but the current checkout: no worktree, no base, no previous one. */
export function currentCheckoutOnly(
  folder: string,
  defaultChoice: ConversationCheckoutOptions['defaultChoice'] = 'current',
): ConversationCheckoutOptions {
  return {
    folder,
    offersWorktrees: false,
    current: { branch: null, isWorktree: false },
    bases: [],
    defaultBase: null,
    hasRemote: false,
    previous: null,
    defaultChoice,
  };
}
