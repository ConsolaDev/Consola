/**
 * What the embedding app reads for a row the person opens: the parts of an item the thread's
 * projection leaves out (a command's output, an edit's diff, a tool's result), asked for only
 * while the row is open, as t3's inspector asks (`V2ItemInspector`, `CommandOutputPanel`).
 *
 * The view opens no connection, so the app answers each of these over its own. An app that hands
 * none in (a stored record, which keeps what the wire carried and no more) has rows that say the
 * output was not kept. A row names an item by its thread and id, never by a path: which file an
 * image is read from is the host's to take from the item's own record.
 */
import type { OrchestrationV2TurnItem, ThreadId, TurnItemId } from '@consola/conversation';
import type { CommandOutputView } from '@consola/conversation-client/state/command-output';

/** An item, by the thread it came from and its id there (a projected row's source). */
export interface TurnItemRef {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
}

/** An image of an item: the file a tool opened, or one of the images its result holds. */
export type TurnItemImage =
  | { readonly kind: 'viewed' }
  | { readonly kind: 'output'; readonly index: number };

/** A command's output as it is followed: its frames folded, or why it cannot be read. */
export type CommandOutputUpdate = { readonly view: CommandOutputView } | { readonly error: string };

export interface ConversationItemSource {
  /** The item whole, or null when the thread has it no more. Rejects with the host's refusal. */
  readonly item: (ref: TurnItemRef) => Promise<OrchestrationV2TurnItem | null>;
  /**
   * Follows a command's output while its row is open: live while it runs, then its final output.
   * Answers the way to stop. Without it, the row reads the item once it has finished.
   */
  readonly commandOutput?:
    | ((ref: TurnItemRef, onChange: (update: CommandOutputUpdate) => void) => () => void)
    | undefined;
  /** One of an item's images, as its bytes (PNG, JPEG, GIF or WebP); undefined for none. */
  readonly image?:
    | ((ref: TurnItemRef, image: TurnItemImage) => Promise<Blob | undefined>)
    | undefined;
}

/** A file an agent's edit changed, for the app to show in its own view of the changes. */
export interface OpenFileChange extends TurnItemRef {
  readonly path: string;
}
