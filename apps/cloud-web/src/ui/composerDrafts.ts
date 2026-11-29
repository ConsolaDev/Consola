import { useCallback, useSyncExternalStore } from 'react';
import { EMPTY_DRAFT, isEmptyDraft } from '@consola/conversation-ui';
import type { ComposerDraft, DraftUpdate } from '@consola/conversation-ui';

/*
 * What a person left in a session's composer while they moved around the dashboard: the box's
 * text, the files attached to it, and the message the host has not confirmed yet, as the command
 * that was sent. It lives in
 * the page's memory, per session, so leaving the session's page (or its run's Conversation tab)
 * and coming back finds the text where it was, and a message sent again after a lost
 * confirmation keeps its ids; nothing is written to storage, so a reload starts empty.
 */

const drafts = new Map<string, ComposerDraft>();
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** The draft held for `sessionId`: an empty one when nothing is held. */
export function composerDraftOf(sessionId: string): ComposerDraft {
  return drafts.get(sessionId) ?? EMPTY_DRAFT;
}

/**
 * Applies `update` to the draft held for `sessionId` now: a send that settles after its view
 * unmounted applies to what the person left there since.
 */
export function updateComposerDraft(sessionId: string, update: DraftUpdate): void {
  const next = update(composerDraftOf(sessionId));
  if (isEmptyDraft(next)) drafts.delete(sessionId);
  else drafts.set(sessionId, next);
  for (const listener of listeners) listener();
}

/** The draft held for `sessionId`, and the composer's `onDraftChange` for it. */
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
