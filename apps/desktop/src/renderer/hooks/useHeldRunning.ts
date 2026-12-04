import { useSyncExternalStore } from 'react';
import type { Session } from '../../shared/workspace';
import { conversationKey, heldConversation, onHeldChange } from '../services/conversationRegistry';
import type { ConversationRunningView, HeldRunning } from '../services/conversationRunning';

const nothing = () => () => {};

/** What a session's agent has running, as its held conversation has it now. */
export interface SessionRunning extends ConversationRunningView {
  readonly actions: HeldRunning;
}

/**
 * What a session's agent has running, for what is drawn beside its pane. Null for a terminal
 * session, and while the window holds no conversation for it: this never opens one.
 */
export function useHeldRunning(
  session: Pick<Session, 'id' | 'claudeSessionId' | 'onMachineHost'>,
): SessionRunning | null {
  const held = useSyncExternalStore(onHeldChange, () =>
    session.onMachineHost ? (heldConversation(conversationKey(session))?.running ?? null) : null,
  );
  const view = useSyncExternalStore(held?.subscribe ?? nothing, () => held?.view() ?? null);
  return held === null || view === null ? null : { ...view, actions: held };
}
