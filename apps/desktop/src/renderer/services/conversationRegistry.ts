import type { Session } from '../../shared/workspace';
import type { HeldSubagents } from './conversationSubagents';
import type { HeldRunning } from './conversationRunning';
import type { HeldSideChats } from './conversationSideChats';

/**
 * The conversations this window holds open, by session: the light half of
 * `sessionConversation.ts`, with no client in it, so the window's housekeeping
 * (`useConversationHousekeeping`) can let them go without loading the
 * conversation's client into the main bundle (or the website's demo). What is
 * drawn beside the pane reads a held conversation's subagents and what its
 * agent has running here (`useHeldSubagents`, `useHeldRunning`), and never
 * opens one.
 *
 * A conversation outlives its view, as a terminal does ("Terminals Outlive
 * Their Views"): the pane unmounts on every tab switch, the conversation runs
 * on in the machine host, and this window's client stays connected, so a
 * remount draws the projection it holds and follows the thread on from its
 * last sequence. The window lets one go when its session is no longer in the
 * window's workspace (deleted, or the window shows another workspace), and,
 * past `MAX_HELD_CONVERSATIONS`, the one shown least recently that no view
 * shows now. A conversation let go is opened again when its session is shown:
 * a new port, and the thread from a snapshot. What is kept per session beside its conversation
 * (its composer's draft) goes only with its session (`keepSessionsOf`), as a terminal's text
 * does: a workspace switch keeps it.
 */

/** How many conversations a window keeps connected while no view shows them. */
export const MAX_HELD_CONVERSATIONS = 8;

/** What the registry holds of one: enough to close it and to choose which goes first. */
export interface HeldConversation {
  readonly sessionId: string;
  /** Its subagents, for the header and the info panel. */
  readonly subagents?: HeldSubagents;
  /** What its agent has running, for the info panel. */
  readonly running?: HeldRunning;
  /** Its side chats, for the info panel. */
  readonly sideChats?: HeldSideChats;
  close(): void;
}

/** The key a session's conversation is held under: the session and the conversation it names. */
export function conversationKey(session: Pick<Session, 'id' | 'claudeSessionId'>): string {
  return `${session.id}:${session.claudeSessionId}`;
}

interface Entry {
  readonly held: HeldConversation;
  views: number;
  lastShown: number;
}

const held = new Map<string, Entry>();
let clock = 0;
const heldListeners = new Set<() => void>();

/** Hears when a conversation is held or let go, once whatever did it has finished. */
export function onHeldChange(listener: () => void): () => void {
  heldListeners.add(listener);
  return () => {
    heldListeners.delete(listener);
  };
}

// Later, never at once: a pane holds its conversation as it renders, and no other may render then.
const heldChanged = () =>
  queueMicrotask(() => {
    for (const listener of [...heldListeners]) listener();
  });

/** The conversation held for a session, under its key (the session and its conversation). */
export function heldConversation(key: string): HeldConversation | undefined {
  return held.get(key)?.held;
}

/** Holds a conversation just opened, letting go of the least recently shown past the cap. */
export function holdConversation(key: string, conversation: HeldConversation): void {
  held.set(key, { held: conversation, views: 0, lastShown: ++clock });
  heldChanged();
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

/** Lets go of every conversation whose session is not in `sessionIds`. */
export function keepConversationsOf(sessionIds: ReadonlySet<string>): void {
  for (const [key, entry] of [...held.entries()]) {
    if (!sessionIds.has(entry.held.sessionId)) letGo(key);
  }
}

const sessionListeners = new Set<(sessionIds: ReadonlySet<string>) => void>();

/**
 * Hears which conversation sessions still exist, in any workspace, each time that changes: what
 * is kept per session beside its conversation (its composer's draft) goes only with its session.
 */
export function onSessionsExisting(
  listener: (sessionIds: ReadonlySet<string>) => void,
): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

/** Tells what is kept per session which conversation sessions still exist, in any workspace. */
export function keepSessionsOf(sessionIds: ReadonlySet<string>): void {
  for (const listener of sessionListeners) listener(sessionIds);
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
  heldChanged();
}
