import { useCallback, useSyncExternalStore } from 'react';
import type { ModelPickerProps } from '@consola/conversation-ui';
import { onSessionsExisting } from '../../services/conversationRegistry';
import { useNewSessionPicksStore } from '../../stores/newSessionPicksStore';
import type { PickedModel } from '../../stores/newSessionPicksStore';

/*
 * The model each session's next message runs on, as the person picked it, held by the window while
 * the session's pane is away (a tab switch unmounts it), as its composer's draft is. In memory
 * only, and gone with its session.
 */

type Selection = ModelPickerProps['selection'];

const picks = new Map<string, Selection>();
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** The session's pick, and the way to make one, which every new session of its harness starts on. */
export function useModelPick(
  sessionId: string,
  harnessId: string,
): [Selection | null, (picked: Selection) => void] {
  const picked = useSyncExternalStore(subscribe, () => picks.get(sessionId) ?? null);
  const pick = useCallback(
    (next: Selection) => {
      picks.set(sessionId, next);
      useNewSessionPicksStore.getState().pickModel(harnessId, next);
      for (const listener of listeners) listener();
    },
    [sessionId, harnessId],
  );
  return [picked, pick];
}

/**
 * What a conversation with no messages yet starts on: the model last picked on its harness (else
 * the thread's own) with the options picked with it. The conversation checks it as it does any
 * pick (`SessionConversation.modelSelection`), so a model or option the host no longer offers is
 * never sent.
 */
export function rememberedSelection(
  threadModel: Selection | null,
  remembered: PickedModel | undefined,
): Selection | null {
  if (threadModel === null || remembered === undefined) return null;
  return {
    instanceId: threadModel.instanceId,
    model: remembered.model ?? threadModel.model,
    options: [...remembered.options],
  };
}

onSessionsExisting((sessionIds) => {
  for (const sessionId of [...picks.keys()]) {
    if (!sessionIds.has(sessionId)) picks.delete(sessionId);
  }
});
