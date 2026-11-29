import type { CloudSessionPass } from './cloudSession';

/*
 * A running session's chat, as the page reads it: where its host is reached, how the connection
 * to it stands, the models the person may pick for the next message, and where its images may
 * load from. The connection itself is `services/sessionChat.ts`'s; the view is
 * `@consola/conversation-ui`'s, which `ui/SessionChat.tsx` mounts.
 */

/**
 * The origins a conversation's images may load from: none. An agent's answer can name any image,
 * and fetching one can carry data out in its address, so the view draws each as a link instead
 * (`@consola/conversation-ui`, "Images load only from allowed origins"). The page's content
 * security policy lists the same origins (`contentSecurity.ts`).
 */
export const CONVERSATION_IMAGE_ORIGINS: readonly string[] = [];

/**
 * Whether the chat takes the pass's address as the session gateway's (`apps/session-gateway`),
 * so the client refuses one that does not name this very session before it sends a pass. The API
 * says where the address leads (`via`), and the page never reads it from the address. Only its
 * `host`, a session host's own address with no gateway in front, drops that check: anything else
 * keeps it, so the check fails closed.
 */
export function throughGateway(pass: Pick<CloudSessionPass, 'via'>): boolean {
  return pass.via !== 'host';
}

/**
 * How the chat's connection to the session's host stands: its first attempt under way, up, the
 * last attempt failed and another follows by itself (`retrying`), or stopped until the person
 * tries again (`blocked`: the host refused the pass, or its address). `words` are the client's
 * sentence for the failure, which names the host by the page's label, never its address.
 */
export type ChatConnection =
  | { kind: 'connecting' }
  | { kind: 'connected' }
  | { kind: 'retrying'; words: string }
  | { kind: 'blocked'; words: string };

/** A model the next message may run on: one the session's harness offers, by its slug. */
export type ModelChoice = { slug: string; name: string };

/**
 * The model the picker shows: the person's pick while the harness still offers it, else the
 * thread's own, else none (the thread has not loaded, or its model is not one offered).
 */
export function shownModel(
  choices: readonly ModelChoice[],
  picked: string | null,
  threadModel: string | null,
): string | null {
  const offered = (slug: string | null) => slug !== null && choices.some((c) => c.slug === slug);
  if (offered(picked)) return picked;
  if (offered(threadModel)) return threadModel;
  return null;
}
