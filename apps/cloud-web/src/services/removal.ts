/*
 * Where a refusal for a removed member is announced. A call about a workspace that answers 403
 * `not_a_member` still reads as `switched` to the page that made it; this tells the app, once
 * and for the whole page, so it can say "You’re no longer in …" and move on (`domain/removal.ts`).
 */

type Listener = (workspaceId: string) => void;
const listeners = new Set<Listener>();

/** Says that the person is no longer a member of `workspaceId`. */
export function reportRemoved(workspaceId: string): void {
  for (const listener of listeners) listener(workspaceId);
}

/** Calls `listener` for every report until the returned function is called. */
export function onRemoved(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
