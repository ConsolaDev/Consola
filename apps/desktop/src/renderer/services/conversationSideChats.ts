import type { ThreadId } from '@consola/conversation';

/** One of a session's side chats, as a row names it. */
export interface HeldSideChat {
  readonly threadId: ThreadId;
  readonly title: string;
}

/**
 * A held conversation's side chats, for what is drawn beside its pane (the info panel's Side chats
 * section): the list the conversation already follows for the side panel's tab, and the way to
 * choose the one that tab shows. Reading it asks the host nothing.
 */
export interface HeldSideChats {
  /** The side chats now, oldest first: the same array until the host lists them anew. */
  readonly list: () => readonly HeldSideChat[];
  /** Calls `onChange` after each change of the conversation's view; answers the way to stop. */
  readonly subscribe: (onChange: () => void) => () => void;
  /** Chooses the side chat the side panel's tab shows. */
  readonly select: (threadId: ThreadId) => void;
}
