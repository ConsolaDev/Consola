import { isOrchestrationV2WorkActive } from '@consola/conversation';
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from '@consola/conversation';
import type { ConversationThreadState } from '@consola/conversation-client/state/thread';
import { deriveThreadSubagents } from '@consola/conversation-client/state/thread-subagents';
import type { ThreadSubagent } from '@consola/conversation-client/state/thread-subagents';

/**
 * The subagents of a session's conversation, and which of them the person has open: its path, from
 * the conversation's own subagent to the deepest. It belongs to the held conversation, so it
 * outlives the pane, as the conversation does. The pane draws it; the header and the info panel
 * reach it through the registry (`useHeldSubagents`), so neither loads the conversation's client.
 *
 * It opens no connection: the conversation hands in its thread and how to follow another, over its
 * own port (`sessionConversation.ts`; the website's demo, from the page's memory). Each subagent
 * on the path is followed, and the last `SUBAGENTS_KEPT_FOLLOWED` left, so going back into one is
 * quick; any other is let go.
 */

/** How many subagents no longer open are still followed. */
export const SUBAGENTS_KEPT_FOLLOWED = 3;

/** A thread as the window follows it. */
export interface ThreadFollow {
  /** The thread now: null until the follower has a state. */
  readonly view: () => ConversationThreadState | null;
  /** Calls `onChange` after each change; answers the way to stop. */
  readonly subscribe: (onChange: () => void) => () => void;
}

/** A followed thread, and the way to let it go. */
export interface FollowedThread extends ThreadFollow {
  readonly stop: () => void;
}

/** A subagent the person has open. */
export interface OpenSubagent {
  readonly threadId: ThreadId;
  readonly title: string;
  /** Its parent's record of it; null when no thread held here has one. */
  readonly record: OrchestrationV2Subagent | null;
}

export interface ConversationSubagentsView {
  /** Whether the host serves a subagent's thread: its config says so. Null until it has come. */
  readonly offered: boolean | null;
  /** The open subagents, the deepest last; empty while the conversation itself is shown. */
  readonly path: readonly OpenSubagent[];
  /** The subagents of what is shown: the conversation's, or those of the deepest one open. */
  readonly list: readonly ThreadSubagent[];
  /** How many of `list` are at work. */
  readonly running: number;
  /** How the conversation itself stands: at work, or waiting for the person's answer. */
  readonly conversation: 'working' | 'waiting' | 'idle';
  /** The subagent the person has just come back from, until its row has been found. */
  readonly returnTo: ThreadId | null;
  /** The person's own step brought what is shown, so it takes the keyboard (`shown`). */
  readonly takesKeyboard: boolean;
}

/** What is drawn beside the pane: which subagents there are, and the way to open one. */
export interface HeldSubagents {
  /** The view now: the same object until something in it changes. */
  readonly view: () => ConversationSubagentsView;
  /** Calls `onChange` after each change of the view; answers the way to stop. */
  readonly subscribe: (onChange: () => void) => () => void;
  /** Opens a subagent of what is shown. */
  readonly open: (threadId: ThreadId) => void;
  /** Goes back to the subagent at `depth` of the path; 0 is the conversation. */
  readonly goTo: (depth: number) => void;
  /** Goes back one level. */
  readonly back: () => void;
  /** Shows the conversation again, with no row to come back to. */
  readonly leave: (options: { readonly takeKeyboard: boolean }) => void;
}

export interface ConversationSubagents extends HeldSubagents {
  /** What is shown has the keyboard it asked for. */
  readonly shown: () => void;
  /** The row of `returnTo` has been found. */
  readonly returned: () => void;
  /** One subagent's thread, followed from the first ask on. */
  readonly thread: (threadId: ThreadId) => ThreadFollow;
  /** The conversation's thread changed, or its host's config came. */
  readonly changed: (offered?: boolean) => void;
  /** Lets every followed thread go. */
  readonly close: () => void;
}

export interface SubagentPorts {
  /** The session's own thread as it is held now. */
  readonly projection: () => OrchestrationV2ThreadProjection | null;
  readonly follow: (threadId: ThreadId) => FollowedThread;
}

const NO_ROWS: readonly ThreadSubagent[] = [];

export const NO_SUBAGENTS: ConversationSubagentsView = {
  offered: null,
  path: [],
  list: NO_ROWS,
  running: 0,
  conversation: 'idle',
  returnTo: null,
  takesKeyboard: false,
};

const WORKS: ReadonlySet<string> = new Set(['preparing', 'starting', 'running']);

function standing(projection: Projected | null): ConversationSubagentsView['conversation'] {
  const runs = projection?.runs ?? [];
  if (runs.some((run) => run.status === 'waiting')) return 'waiting';
  return runs.some((run) => WORKS.has(run.status)) ? 'working' : 'idle';
}

const sameRow = (a: ThreadSubagent, b: ThreadSubagent): boolean =>
  a.id === b.id &&
  a.childThreadId === b.childThreadId &&
  a.status === b.status &&
  a.title === b.title &&
  a.progress === b.progress &&
  a.result === b.result &&
  a.startedAt?.epochMilliseconds === b.startedAt?.epochMilliseconds &&
  a.completedAt?.epochMilliseconds === b.completedAt?.epochMilliseconds;

/** `next`, with the rows that did not change as they were, so nothing is drawn again for them. */
function keptRows(
  before: readonly ThreadSubagent[],
  next: readonly ThreadSubagent[],
): readonly ThreadSubagent[] {
  const known = new Map(before.map((row) => [row.id, row]));
  const rows = next.map((row) => {
    const kept = known.get(row.id);
    return kept !== undefined && sameRow(kept, row) ? kept : row;
  });
  return rows.length === before.length && rows.every((row, index) => row === before[index])
    ? before
    : rows;
}

type Projected = Pick<OrchestrationV2ThreadProjection, 'runs' | 'subagents'>;

/** Reads a thread's rows once per change of its subagents: it changes with every word it streams. */
function makeRowsOf(): (projection: Projected | null) => readonly ThreadSubagent[] {
  const read = new WeakMap<object, { runs: unknown; rows: readonly ThreadSubagent[] }>();
  return (projection) => {
    if (projection === null || projection.subagents.length === 0) return NO_ROWS;
    const kept = read.get(projection.subagents);
    if (kept?.runs === projection.runs) return kept.rows;
    const rows = deriveThreadSubagents(projection);
    read.set(projection.subagents, { runs: projection.runs, rows });
    return rows;
  };
}

export function makeConversationSubagents(ports: SubagentPorts): ConversationSubagents {
  let view = NO_SUBAGENTS;
  let closed = false;
  const listeners = new Set<() => void>();
  /** In the order they were last shown: the newest last. */
  const follows = new Map<
    ThreadId,
    { readonly follow: FollowedThread; readonly off: () => void }
  >();
  const rowsOf = makeRowsOf();

  const projectionOf = (threadId: ThreadId) =>
    follows.get(threadId)?.follow.view()?.stream.projection ?? null;

  /** `threadId`'s record, with its row's title, in the threads above it, the nearest first. */
  const recordIn = (
    threadId: ThreadId,
    above: readonly ThreadId[],
  ): Pick<OpenSubagent, 'title' | 'record'> | null => {
    const projections = [...above.map(projectionOf).reverse(), ports.projection()];
    for (const projection of projections) {
      const row = rowsOf(projection).find((each) => each.childThreadId === threadId);
      const record = projection?.subagents.find((each) => each.id === row?.id);
      if (row !== undefined && record !== undefined) return { title: row.title, record };
    }
    return null;
  };

  const pathOf = (threadIds: readonly ThreadId[]): readonly OpenSubagent[] => {
    const path = threadIds.map((threadId, index): OpenSubagent => {
      const before = view.path.find((each) => each.threadId === threadId);
      const found = recordIn(threadId, threadIds.slice(0, index));
      // Its record may go (a turn rolled back); what it was called stays.
      const title = found?.title ?? before?.title ?? 'Subagent';
      const record = found?.record ?? before?.record ?? null;
      return before?.title === title && before.record === record
        ? before
        : { threadId, title, record };
    });
    return path.length === view.path.length && path.every((each, i) => each === view.path[i])
      ? view.path
      : path;
  };

  const listOf = (path: readonly OpenSubagent[]): readonly ThreadSubagent[] => {
    const shown = path.at(-1);
    if (shown === undefined) return rowsOf(ports.projection());
    const own = rowsOf(projectionOf(shown.threadId));
    const main = ports.projection();
    const parent = shown.record?.id;
    if (main === null || parent === undefined) return own;
    // Claude lists a subagent's own subagents on the session's thread, named by their parent.
    const started = new Set(
      main.subagents.filter((each) => each.parentNodeId === parent).map((each) => each.id),
    );
    if (started.size === 0) return own;
    const listed = new Set(own.map((each) => each.childThreadId ?? each.id));
    return [
      ...own,
      ...rowsOf(main).filter(
        (each) =>
          started.has(each.id) && each.id !== parent && !listed.has(each.childThreadId ?? each.id),
      ),
    ];
  };

  const show = (
    next: Partial<Pick<ConversationSubagentsView, 'offered' | 'returnTo' | 'takesKeyboard'>> & {
      readonly path?: readonly ThreadId[];
    },
  ) => {
    if (closed) return;
    const path = pathOf(next.path ?? view.path.map((each) => each.threadId));
    const list = keptRows(view.list, listOf(path));
    const shown: ConversationSubagentsView = {
      offered: next.offered ?? view.offered,
      path,
      list,
      running:
        list === view.list
          ? view.running
          : list.filter((each) => isOrchestrationV2WorkActive(each.status)).length,
      conversation: standing(ports.projection()),
      returnTo: next.returnTo === undefined ? view.returnTo : next.returnTo,
      takesKeyboard: next.takesKeyboard ?? view.takesKeyboard,
    };
    if (
      shown.offered === view.offered &&
      shown.path === view.path &&
      shown.list === view.list &&
      shown.conversation === view.conversation &&
      shown.returnTo === view.returnTo &&
      shown.takesKeyboard === view.takesKeyboard
    ) {
      return;
    }
    view = shown;
    for (const listener of [...listeners]) listener();
  };

  const letGo = (threadId: ThreadId) => {
    const followed = follows.get(threadId);
    if (followed === undefined) return;
    follows.delete(threadId);
    followed.off();
    followed.follow.stop();
  };

  const followed = (threadId: ThreadId): FollowedThread => {
    const known = follows.get(threadId);
    if (known !== undefined) return known.follow;
    const follow = ports.follow(threadId);
    const off = follow.subscribe(() => {
      // Only what is open is read from it.
      if (view.path.some((each) => each.threadId === threadId)) show({});
    });
    follows.set(threadId, { follow, off });
    return follow;
  };

  /** The newest last, and no more than are kept of those not on `path`. */
  const letOldOnesGo = (path: readonly ThreadId[]) => {
    const left = [...follows.keys()].filter((threadId) => !path.includes(threadId));
    for (const threadId of left.slice(0, Math.max(0, left.length - SUBAGENTS_KEPT_FOLLOWED))) {
      letGo(threadId);
    }
  };

  const goTo = (depth: number, next: { returnTo: ThreadId | null; takesKeyboard: boolean }) => {
    const path = view.path.map((each) => each.threadId);
    if (closed || depth >= path.length) return;
    // What is left now is the last of those not open any more.
    for (const threadId of path.slice(depth)) {
      const entry = follows.get(threadId);
      if (entry === undefined) continue;
      follows.delete(threadId);
      follows.set(threadId, entry);
    }
    show({ path: path.slice(0, depth), ...next });
    letOldOnesGo(path.slice(0, depth));
  };

  const back = (depth: number) =>
    goTo(depth, { returnTo: view.path[depth]?.threadId ?? null, takesKeyboard: false });

  return {
    view: () => view,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    open(threadId) {
      if (closed) return;
      const path = view.path.map((each) => each.threadId);
      const at = path.indexOf(threadId);
      if (at !== -1) {
        back(at + 1);
        return;
      }
      // One its host refused before is asked for again.
      if (follows.get(threadId)?.follow.view()?.status === 'failed') letGo(threadId);
      followed(threadId);
      show({ path: [...path, threadId], returnTo: null, takesKeyboard: true });
    },
    goTo: (depth) => back(Math.max(0, depth)),
    back: () => back(Math.max(0, view.path.length - 1)),
    leave: ({ takeKeyboard }) => goTo(0, { returnTo: null, takesKeyboard: takeKeyboard }),
    shown: () => show({ takesKeyboard: false }),
    returned: () => show({ returnTo: null }),
    thread: (threadId) => followed(threadId),
    changed: (offered) => show(offered === undefined ? {} : { offered }),
    close() {
      if (closed) return;
      closed = true;
      listeners.clear();
      for (const threadId of [...follows.keys()]) letGo(threadId);
    },
  };
}
