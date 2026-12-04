import { useCallback, useSyncExternalStore } from 'react';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import { latestExecutedRun } from '@consola/conversation/orchestrationV2ThreadError';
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
 *
 * Until main's options have come, a first message never goes to the current checkout by default
 * where new conversations get a worktree: the composer is handed a checkout that is `pending`,
 * which refuses the message in words, and offers Try again once the read failed. Where the
 * default is the current checkout, the message goes as it always did.
 */

/** What the person changed of the choice; anything left out follows main's options. */
export interface CheckoutPick {
  readonly choice?: CheckoutChoice;
  readonly base?: string;
  readonly startFromOrigin?: boolean;
}

/** A session's pick, the options main last read for it, and whether the last read failed. */
export interface HeldCheckout {
  readonly pick: CheckoutPick;
  readonly options: ConversationCheckoutOptions | null;
  readonly readFailed: boolean;
}

const EMPTY: HeldCheckout = { pick: {}, options: null, readFailed: false };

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
  if (current.options === options && !current.readFailed) return;
  held.set(sessionId, { ...current, options, readFailed: false });
  changed();
}

/** A read of the session's options is under way: an earlier failure is no longer said. */
export function checkoutReadStarted(sessionId: string): void {
  const current = heldCheckoutOf(sessionId);
  if (!current.readFailed) return;
  held.set(sessionId, { ...current, readFailed: false });
  changed();
}

/** The read of the session's options failed: what was read before, if anything, stays. */
export function checkoutReadFailed(sessionId: string): void {
  const current = heldCheckoutOf(sessionId);
  if (current.readFailed) return;
  held.set(sessionId, { ...current, readFailed: true });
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
 *   worktree first. None while the first run waits on its worktree (`waitsOnWorktree`): the setup
 *   card says where it will work.
 * - **The choices**: the current checkout; a new worktree, where main offers worktrees and there is
 *   a base to start from; the previous worktree, where main found one.
 * - **The current branch** is the folder's as the window reads it now (`liveBranch`), which the
 *   default base follows where it was the folder's branch, so neither goes stale.
 * - **The choice shown** is the person's, else the workspace's default, when offered; else the
 *   current checkout. The base is the person's while main still lists it, else main's default,
 *   else the first listed; the origin switch is on unless the person turned it off, and there
 *   only with a remote.
 * - **Not read yet**: while main's options have not come for a thread with no run, and new
 *   conversations get a worktree here (`workspaceDefault`), a checkout that is `pending` (with
 *   `retry` once the read failed), so the first message waits rather than going to the current
 *   checkout; where the default is the current checkout, none.
 */
export function checkoutFor(input: {
  readonly options: ConversationCheckoutOptions | null;
  readonly pick: CheckoutPick;
  readonly projection: Pick<OrchestrationV2ThreadProjection, 'thread' | 'runs'> | null;
  readonly change: (update: CheckoutPick) => void;
  /** The workspace's choice for new conversations (`Workspace.conversationCheckout`). */
  readonly workspaceDefault: CheckoutDefault;
  /** The last read of the options failed. */
  readonly readFailed: boolean;
  /** Reads the options again. */
  readonly retry: () => void;
  /**
   * The folder's branch as the window reads it now (`checkoutStore`, read again as the window
   * regains focus): null while HEAD is detached, undefined until it has been read.
   */
  readonly liveBranch?: string | null | undefined;
}): ComposerCheckout | null {
  const { options, pick, projection, change } = input;
  if (projection === null) return null;
  if (options === null) return pendingCheckout({ ...input, projection });
  const threadWorktree = projection.thread.worktreePath;
  if (threadWorktree === null && !options.offersWorktrees && !options.current.isWorktree) {
    return null;
  }
  if (waitsOnWorktree(projection)) return null;
  const currentBranch = input.liveBranch === undefined ? options.current.branch : input.liveBranch;
  const where =
    threadWorktree === null
      ? { folder: options.folder, branch: currentBranch, worktree: options.current.isWorktree }
      : { folder: threadWorktree, branch: projection.thread.branch, worktree: true };
  const locked =
    projection.runs.length > 0 ||
    threadWorktree !== null ||
    options.current.isWorktree ||
    !options.offersWorktrees;
  // A base the person picked counts only while main still lists it: a branch deleted since is
  // dropped rather than sent, for the host to fail on.
  const heldBase =
    pick.base !== undefined && options.bases.includes(pick.base) ? pick.base : undefined;
  const base = heldBase ?? defaultBaseOf(options, currentBranch) ?? options.bases[0] ?? null;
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

/**
 * Whether the thread's first run waits on a worktree the host is making, or whose making failed or
 * was stopped: it has started nowhere yet, and the setup card says where it will work, so no strip
 * says the current checkout meanwhile.
 */
function waitsOnWorktree(projection: Pick<OrchestrationV2ThreadProjection, 'thread' | 'runs'>) {
  if (projection.thread.worktreePath !== null) return false;
  const latest = latestExecutedRun(projection.runs);
  return (
    latest !== null &&
    latest.startedAt === null &&
    latest.workspacePreparation !== undefined &&
    (latest.status === 'preparing' || latest.status === 'failed' || latest.status === 'interrupted')
  );
}

/**
 * The base a new worktree starts from by default: main's, unless main's was the folder's branch
 * then and the folder is on another listed branch now, which it follows.
 */
function defaultBaseOf(
  options: ConversationCheckoutOptions,
  currentBranch: string | null,
): string | null {
  const followsBranch =
    options.defaultBase !== null && options.defaultBase === options.current.branch;
  if (followsBranch && currentBranch !== null && options.bases.includes(currentBranch)) {
    return currentBranch;
  }
  return options.defaultBase;
}

/** Where new conversations of a workspace start, as `Workspace.conversationCheckout` says it. */
export type CheckoutDefault = 'current' | 'new-worktree';

/** The checkout while main's options are unread: see `checkoutFor`. */
function pendingCheckout(input: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, 'thread' | 'runs'>;
  readonly workspaceDefault: CheckoutDefault;
  readonly readFailed: boolean;
  readonly retry: () => void;
}): ComposerCheckout | null {
  const { projection } = input;
  if (input.workspaceDefault !== 'new-worktree') return null;
  if (projection.runs.length > 0 || projection.thread.worktreePath !== null) return null;
  const ignore = () => undefined;
  return {
    locked: false,
    where: { folder: '', branch: null, worktree: false },
    choices: ['current'],
    chosen: 'current',
    previous: null,
    bases: [],
    base: null,
    startFromOrigin: null,
    choose: ignore,
    chooseBase: ignore,
    setStartFromOrigin: ignore,
    start: null,
    pending: { retry: input.readFailed ? input.retry : null },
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
