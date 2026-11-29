import { useCallback, useSyncExternalStore } from 'react';
import { EMPTY_DRAFT, isEmptyDraft, typed } from '@consola/conversation-ui';
import type { ComposerDraft, DraftUpdate } from '@consola/conversation-ui';
import { onSessionsExisting } from '../../services/conversationRegistry';

/*
 * Each session's composer draft, held by the window while its pane is away: the pane unmounts on
 * every tab switch, so the text survives, and a message the host has not confirmed keeps its ids,
 * so sending it again after the client's 60 seconds is the same command. A send that settles
 * while the pane is away still updates its session's draft (`DraftUpdate` is handed the draft
 * held then). A draft outlives its conversation too: a workspace switch lets the conversation go
 * but keeps the draft, as a terminal keeps its text, and a draft goes only with its session
 * (`onSessionsExisting`). In memory only, never written anywhere.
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

/**
 * Text handed to a conversation from outside its composer (a Fix, a code selection, a page's
 * screenshot), as a paste into a terminal session's CLI types it: at the end of the draft, after a
 * space when the draft does not end in whitespace, and never sent. The person finishes and sends
 * it; the composer shows it whether its pane is on screen now or later.
 */
export function pasteIntoComposerDraft(sessionId: string, text: string): void {
  updateComposerDraft(sessionId, (current) => {
    const joint = current.text === '' || /\s$/.test(current.text) ? '' : ' ';
    return typed(`${current.text}${joint}${text}`)(current);
  });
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

onSessionsExisting((sessionIds) => {
  let dropped = false;
  for (const sessionId of [...drafts.keys()]) {
    if (!sessionIds.has(sessionId)) {
      drafts.delete(sessionId);
      dropped = true;
    }
  }
  if (dropped) changed();
});
