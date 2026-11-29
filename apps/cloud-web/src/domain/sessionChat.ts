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

/** A session's first label on the session gateway: its id, a dash and the API's 20-hex tag. */
const GATEWAY_LABEL =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{20}$/;

/**
 * Whether the address a pass names is the session gateway's (`<session id>-<tag>.sessions.…`,
 * `apps/session-gateway`), rather than a sandbox's own. The API's pass answer does not say, so the
 * page reads it from the address: a first label that names a session as the gateway does, under
 * at least one more. The client then checks that the label names this very session, and refuses
 * any other before a pass is sent. A sandbox's own address (`127.0.0.1:<port>` in development, a
 * provider's `<port>-<id>.<domain>`) never has such a label.
 */
export function isGatewayAddress(hostUrl: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(hostUrl).hostname;
  } catch {
    return false;
  }
  const [first, ...rest] = hostname.split('.');
  return rest.length > 0 && first !== undefined && GATEWAY_LABEL.test(first);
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
