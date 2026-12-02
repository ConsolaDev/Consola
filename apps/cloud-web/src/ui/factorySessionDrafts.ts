import { useCallback, useSyncExternalStore } from 'react';

/*
 * What a person left in a factory's New session box while they moved around the dashboard: the
 * first message of a session they have not started yet. It lives in the page's memory, per
 * workspace and factory, so leaving the page and coming back finds the text where it was; nothing
 * is written to storage, so a reload starts empty. A session that started takes it away
 * (`clearFactorySessionDraft`); a refused one leaves it, so the person may send it again.
 */

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();

const keyOf = (workspaceId: string, factoryId: string) => JSON.stringify([workspaceId, factoryId]);

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** The text held for the factory's box: empty when nothing is held. */
export function factorySessionDraftOf(workspaceId: string, factoryId: string): string {
  return drafts.get(keyOf(workspaceId, factoryId)) ?? '';
}

/** Holds `text` for the factory's box, or nothing once it is empty. */
export function setFactorySessionDraft(workspaceId: string, factoryId: string, text: string): void {
  const key = keyOf(workspaceId, factoryId);
  if (text === '') drafts.delete(key);
  else drafts.set(key, text);
  for (const listener of listeners) listener();
}

/** Lets the factory's text go: a session started with it. */
export function clearFactorySessionDraft(workspaceId: string, factoryId: string): void {
  setFactorySessionDraft(workspaceId, factoryId, '');
}

/** The text held for the factory's box, and what sets it. */
export function useFactorySessionDraft(
  workspaceId: string,
  factoryId: string,
): [string, (text: string) => void] {
  const text = useSyncExternalStore(subscribe, () => factorySessionDraftOf(workspaceId, factoryId));
  const change = useCallback(
    (next: string) => setFactorySessionDraft(workspaceId, factoryId, next),
    [workspaceId, factoryId],
  );
  return [text, change];
}
