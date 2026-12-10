import { useSyncExternalStore } from 'react';
import type { Session } from '../../shared/workspace';
import { conversationKey, heldConversation, onHeldChange } from '../services/conversationRegistry';
import type { HeldSideChat, HeldSideChats } from '../services/conversationSideChats';

const nothing = () => () => {};

/** A session's side chats as its held conversation lists them now, and the way to choose one. */
export interface SessionSideChats {
  readonly list: readonly HeldSideChat[];
  readonly select: HeldSideChats['select'];
}

/**
 * The side chats of a session's conversation, for what is drawn beside its pane. Null for a
 * terminal session, and while the window holds no conversation for it: this never opens one.
 */
export function useHeldSideChats(
  session: Pick<Session, 'id' | 'claudeSessionId' | 'onMachineHost'>,
): SessionSideChats | null {
  const held = useSyncExternalStore(onHeldChange, () =>
    session.onMachineHost ? (heldConversation(conversationKey(session))?.sideChats ?? null) : null,
  );
  const list = useSyncExternalStore(held?.subscribe ?? nothing, () => held?.list() ?? null);
  return held === null || list === null ? null : { list, select: held.select };
}
