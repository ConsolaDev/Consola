/**
 * The conversations this window holds open, by session: the light half of
 * `sessionConversation.ts`, with no client in it, so the window's housekeeping
 * (`useConversationHousekeeping`) can let them go without loading the
 * conversation's client into the main bundle (or the website's demo).
 *
 * A conversation outlives its view, as a terminal does ("Terminals Outlive
 * Their Views"): the pane unmounts on every tab switch, the conversation runs
 * on in the machine host, and this window's client stays connected, so a
 * remount draws the projection it holds and follows the thread on from its
 * last sequence. The window lets one go when its session is no longer in the
 * window's workspace (deleted, or the window shows another workspace), and,
 * past `MAX_HELD_CONVERSATIONS`, the one shown least recently that no view
 * shows now. A conversation let go is opened again when its session is shown:
 * a new port, and the thread from a snapshot.
 */

/** How many conversations a window keeps connected while no view shows them. */
export const MAX_HELD_CONVERSATIONS = 8;

/** What the registry holds of one: enough to close it and to choose which goes first. */
export interface HeldConversation {
  readonly sessionId: string;
  close(): void;
}

interface Entry {
  readonly held: HeldConversation;
  views: number;
  lastShown: number;
}

const held = new Map<string, Entry>();
let clock = 0;

/** The conversation held for a session, under its key (the session and its conversation). */
export function heldConversation<T extends HeldConversation>(key: string): T | undefined {
  return held.get(key)?.held as T | undefined;
}

/** Holds a conversation just opened, letting go of the least recently shown past the cap. */
export function holdConversation(key: string, conversation: HeldConversation): void {
  held.set(key, { held: conversation, views: 0, lastShown: ++clock });
  const idle = [...held.entries()]
    .filter(([candidate, entry]) => candidate !== key && entry.views === 0)
    .sort(([, a], [, b]) => a.lastShown - b.lastShown);
  while (held.size > MAX_HELD_CONVERSATIONS && idle.length > 0) {
    const [oldest] = idle.splice(0, 1);
    if (oldest) letGo(oldest[0]);
  }
}

/** A view of the conversation mounted; answers its unmount. */
export function showConversation(key: string): () => void {
  const entry = held.get(key);
  if (!entry) return () => {};
  entry.views += 1;
  entry.lastShown = ++clock;
  return () => {
    entry.views = Math.max(0, entry.views - 1);
    entry.lastShown = ++clock;
  };
}

const keptListeners = new Set<(sessionIds: ReadonlySet<string>) => void>();

/**
 * Hears which sessions the window still holds conversations for, each time it lets the others go:
 * what is kept per session beside its conversation (its composer's draft) goes with it.
 */
export function onSessionsKept(listener: (sessionIds: ReadonlySet<string>) => void): () => void {
  keptListeners.add(listener);
  return () => keptListeners.delete(listener);
}

/** Lets go of every conversation whose session is not in `sessionIds`. */
export function keepConversationsOf(sessionIds: ReadonlySet<string>): void {
  for (const [key, entry] of [...held.entries()]) {
    if (!sessionIds.has(entry.held.sessionId)) letGo(key);
  }
  for (const listener of keptListeners) listener(sessionIds);
}

/** How many conversations the window holds: for tests. */
export function heldConversationCount(): number {
  return held.size;
}

function letGo(key: string): void {
  const entry = held.get(key);
  if (!entry) return;
  held.delete(key);
  entry.held.close();
}
