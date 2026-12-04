import { useCallback, useSyncExternalStore } from 'react';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import { folderNameOf, workspaceStartFor } from '@consola/conversation-ui';
import type { CheckoutChoice, ComposerCheckout } from '@consola/conversation-ui';
import type { ConversationCheckoutOptions } from '../../../shared/machineConversation';
import { onSessionsExisting } from '../../services/conversationRegistry';

/*
 * Where each session's empty conversation will work, as the person chose it in the composer's
 * checkout strip (`@consola/conversation-ui`'s `CheckoutStrip`): the choice, the base of a new
 * worktree and whether it starts from origin, with what main last said the checkout offers
 * (`conversationBridge.checkoutOptions`). Held by the window while the pane is away, as the
 * composer's draft is (`composerDrafts.ts`): the pane unmounts on every tab switch, so the choice
 * survives, and the strip is drawn at once from the options last read while main reads them
 * again. Both go only with their session (`onSessionsExisting`). In memory only, never written.
 */

/** What the person changed of the choice; anything left out follows main's options. */
export interface CheckoutPick {
  readonly choice?: CheckoutChoice;
  readonly base?: string;
  readonly startFromOrigin?: boolean;
}

/** A session's pick and the options main last read for it. */
export interface HeldCheckout {
  readonly pick: CheckoutPick;
  readonly options: ConversationCheckoutOptions | null;
}

const EMPTY: HeldCheckout = { pick: {}, options: null };

const held = new Map<string, HeldCheckout>();
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

function changed(): void {
  for (const listener of listeners) listener();
}

/** A session's checkout as the window holds it, or nothing picked and nothing read. */
export function heldCheckoutOf(sessionId: string): HeldCheckout {
  return held.get(sessionId) ?? EMPTY;
}

/** Changes what the person picked for the session's empty conversation. */
export function pickCheckout(sessionId: string, update: CheckoutPick): void {
  const current = heldCheckoutOf(sessionId);
  held.set(sessionId, { ...current, pick: { ...current.pick, ...update } });
  changed();
}

/** Keeps what main last said the session's checkout offers. */
export function keepCheckoutOptions(
  sessionId: string,
  options: ConversationCheckoutOptions | null,
): void {
  const current = heldCheckoutOf(sessionId);
  if (current.options === options) return;
  held.set(sessionId, { ...current, options });
  changed();
}

/** The session's held checkout, for the pane, and the way to change the pick. */
export function useHeldCheckout(sessionId: string): [HeldCheckout, (update: CheckoutPick) => void] {
  const checkout = useSyncExternalStore(subscribe, () => heldCheckoutOf(sessionId));
  const change = useCallback(
    (update: CheckoutPick) => pickCheckout(sessionId, update),
    [sessionId],
  );
  return [checkout, change];
}

/**
 * The composer's `checkout` for a session's conversation, or null for no strip: none until main's
 * options and the thread have come, and none where there is nothing to choose and nothing to say
 * (a folder that is no repository, a folder below a repository's top, a host that makes no
 * worktrees), unless the conversation works in a worktree, which it then says.
 *
 * - **Read only** once the thread has a run, and for a folder that is a worktree already (the New
 *   session dialog put the session there): it says where the conversation works, the thread's own
 *   worktree first.
 * - **The choices**: the current checkout; a new worktree, where main offers worktrees and there is
 *   a base to start from; the previous worktree, where main found one.
 * - **The choice shown** is the person's, else the workspace's default, when offered; else the
 *   current checkout. The base is the person's, else main's default, else the first listed; the
 *   origin switch is on unless the person turned it off, and there only with a remote.
 */
export function checkoutFor(input: {
  readonly options: ConversationCheckoutOptions | null;
  readonly pick: CheckoutPick;
  readonly projection: Pick<OrchestrationV2ThreadProjection, 'thread' | 'runs'> | null;
  readonly change: (update: CheckoutPick) => void;
}): ComposerCheckout | null {
  const { options, pick, projection, change } = input;
  if (options === null || projection === null) return null;
  const threadWorktree = projection.thread.worktreePath;
  if (threadWorktree === null && !options.offersWorktrees && !options.current.isWorktree) {
    return null;
  }
  const where =
    threadWorktree === null
      ? {
          folder: options.folder,
          branch: options.current.branch,
          worktree: options.current.isWorktree,
        }
      : { folder: threadWorktree, branch: projection.thread.branch, worktree: true };
  const locked =
    projection.runs.length > 0 ||
    threadWorktree !== null ||
    options.current.isWorktree ||
    !options.offersWorktrees;
  const base = pick.base ?? options.defaultBase ?? options.bases[0] ?? null;
  const choices: CheckoutChoice[] = ['current'];
  if (options.offersWorktrees && base !== null) choices.push('new-worktree');
  if (options.offersWorktrees && options.previous !== null) choices.push('previous-worktree');
  const wanted = pick.choice ?? options.defaultChoice;
  const chosen: CheckoutChoice = choices.includes(wanted) ? wanted : 'current';
  const startFromOrigin = options.hasRemote ? (pick.startFromOrigin ?? true) : null;
  return {
    locked,
    where,
    choices,
    chosen,
    previous:
      options.previous === null
        ? null
        : { folderName: folderNameOf(options.previous.path), branch: options.previous.branch },
    bases: options.bases,
    base,
    startFromOrigin,
    choose: (choice) => change({ choice }),
    chooseBase: (next) => change({ base: next }),
    setStartFromOrigin: (on) => change({ startFromOrigin: on }),
    start: locked
      ? null
      : workspaceStartFor({
          chosen,
          base,
          startFromOrigin,
          previousPath: options.previous?.path ?? null,
        }),
  };
}

onSessionsExisting((sessionIds) => {
  let dropped = false;
  for (const sessionId of [...held.keys()]) {
    if (!sessionIds.has(sessionId)) {
      held.delete(sessionId);
      dropped = true;
    }
  }
  if (dropped) changed();
});
