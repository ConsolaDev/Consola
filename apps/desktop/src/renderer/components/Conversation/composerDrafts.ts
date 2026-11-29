import { useCallback, useSyncExternalStore } from 'react';
import { EMPTY_DRAFT, isEmptyDraft } from '@consola/conversation-ui';
import type { ComposerDraft, DraftUpdate } from '@consola/conversation-ui';
import { onSessionsKept } from '../../services/conversationRegistry';

/*
 * Each session's composer draft, held by the window while its pane is away: the pane unmounts on
 * every tab switch, so the text survives, and a message the host has not confirmed keeps its ids,
 * so sending it again after the client's 60 seconds is the same command. A send that settles
 * while the pane is away still updates its session's draft (`DraftUpdate` is handed the draft
 * held then). In memory only, never written anywhere; a session the window no longer holds a
 * conversation for (deleted, or another workspace shown) loses its draft with it.
 */

const drafts = new Map<string, ComposerDraft>();
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

function changed(): void {
  for (const listener of listeners) listener();
}

/** A session's draft, or the empty one. */
export function composerDraftOf(sessionId: string): ComposerDraft {
  return drafts.get(sessionId) ?? EMPTY_DRAFT;
}

/** Applies an update to the draft held for the session now; an empty draft is let go. */
export function updateComposerDraft(sessionId: string, update: DraftUpdate): void {
  const next = update(composerDraftOf(sessionId));
  if (isEmptyDraft(next)) drafts.delete(sessionId);
  else drafts.set(sessionId, next);
  changed();
}

/** The session's draft and the way to change it, for the composer's `draft` and `onDraftChange`. */
export function useComposerDraft(
  sessionId: string,
): [ComposerDraft, (update: DraftUpdate) => void] {
  const draft = useSyncExternalStore(subscribe, () => composerDraftOf(sessionId));
  const change = useCallback(
    (update: DraftUpdate) => updateComposerDraft(sessionId, update),
    [sessionId],
  );
  return [draft, change];
}

onSessionsKept((sessionIds) => {
  let dropped = false;
  for (const sessionId of [...drafts.keys()]) {
    if (!sessionIds.has(sessionId)) {
      drafts.delete(sessionId);
      dropped = true;
    }
  }
  if (dropped) changed();
});
