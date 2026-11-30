/**
 * Which session a request is for, read from its host name alone: each running session is reached
 * at an address of its own, `SESSION_GATEWAY_URL` with the session's id and its address tag as the
 * first label of its host (`<session id>-<tag>.sessions.<domain>`), as the API names it
 * (`apps/cloud-api`'s `gatewayAddresses`). The browser's chat keeps only an address's origin, so a
 * host name, not a path, is what tells sessions apart. The tag is the API's signature of the id,
 * which the gateway checks (`AddressTags`) before anything else, so an address nobody was given is
 * refused at once.
 */

/** What stands for a session's id in `SESSION_GATEWAY_URL`, as the API fills it in. */
export const SESSION_PLACEHOLDER = '{session}';

/**
 * A session's address label, as a browser sends it: the session's id (lowercase letters, digits
 * and inner dashes, 42 at most: every session the API starts has a UUID, which is one), a dash,
 * and its tag, 20 lowercase hex characters (`ADDRESS_TAG_LENGTH`).
 */
const SESSION_LABEL = /^([a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?)-([0-9a-f]{20})$/;

/** How long a session's address tag is, in hex characters: 80 bits. */
export const ADDRESS_TAG_LENGTH = 20;

/** A session's address: its id, and the tag the API signed it with. */
export type SessionAddress = { readonly sessionId: string; readonly tag: string };

/**
 * The host name every session's address ends with, from the address template: `.sessions.localhost`
 * for `http://{session}.sessions.localhost:3200`. Null for a template whose host does not start
 * with `{session}.`, names it more than once, or carries a path, a query or a fragment. Another
 * placeholder reads another template the same way: a sandbox link's (`{link}`).
 */
export function hostSuffixOf(template: string, placeholder = SESSION_PLACEHOLDER): string | null {
  const parts = template.split(placeholder);
  if (parts.length !== 2) return null;
  const [scheme = '', rest = ''] = parts;
  if ((scheme !== 'https://' && scheme !== 'http://') || !rest.startsWith('.')) return null;
  let url: URL;
  try {
    url = new URL(`${scheme}s${rest}`);
  } catch {
    return null;
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '') {
    return null;
  }
  const suffix = url.hostname.slice(1);
  // The suffix as written, lowercase: a browser lowers a host, so a template with capitals would
  // name addresses no browser sends.
  if (`s${suffix}` !== url.hostname || !rest.startsWith(suffix)) return null;
  return suffix;
}

/**
 * The session address `hostname` names (the URL's host name: lowercase, no port), or null when it
 * is not one of the gateway's: not under `suffix`, more than one label in front, or a label that is
 * no session's id and tag. Whether the tag is the API's is `AddressTags`'s to say.
 */
export function sessionOfHost(hostname: string, suffix: string): SessionAddress | null {
  if (!hostname.endsWith(suffix)) return null;
  const read = SESSION_LABEL.exec(hostname.slice(0, -suffix.length));
  if (read === null) return null;
  const [, sessionId = '', tag = ''] = read;
  return { sessionId, tag };
}
