import { useSyncExternalStore } from 'react';
import type { Session } from '../../shared/workspace';
import { conversationKey, heldConversation, onHeldChange } from '../services/conversationRegistry';
import type { ConversationSubagentsView, HeldSubagents } from '../services/conversationSubagents';

const nothing = () => () => {};

/** A session's subagents as its held conversation has them now. */
export interface SessionSubagents extends ConversationSubagentsView {
  readonly actions: HeldSubagents;
}

/**
 * The subagents of a session's conversation, for what is drawn beside its pane. Null for a terminal
 * session, and while the window holds no conversation for it: this never opens one.
 */
export function useHeldSubagents(
  session: Pick<Session, 'id' | 'claudeSessionId' | 'onMachineHost'>,
): SessionSubagents | null {
  const held = useSyncExternalStore(onHeldChange, () =>
    session.onMachineHost ? (heldConversation(conversationKey(session))?.subagents ?? null) : null,
  );
  const view = useSyncExternalStore(held?.subscribe ?? nothing, () => held?.view() ?? null);
  return held === null || view === null ? null : { ...view, actions: held };
}
