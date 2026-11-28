/**
 * Which session a request is for, read from its host name alone: each running session is reached
 * at an address of its own, `SESSION_GATEWAY_URL` with the session's id as the first label of its
 * host (`<session id>.sessions.<domain>`), as the API names it (`apps/cloud-api`'s
 * `gatewayAddressOf`). The browser's chat keeps only an address's origin, so a host name, not a
 * path, is what tells sessions apart.
 */

/** What stands for a session's id in `SESSION_GATEWAY_URL`, as the API fills it in. */
export const SESSION_PLACEHOLDER = '{session}';

/**
 * A session's id as the first label of a host name, as a browser sends it: lowercase letters,
 * digits and inner dashes, 63 at most. Every session the API starts has a UUID, which is one.
 */
const SESSION_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The host name every session's address ends with, from the address template: `.sessions.localhost`
 * for `http://{session}.sessions.localhost:3200`. Null for a template whose host does not start
 * with `{session}.`, names it more than once, or carries a path, a query or a fragment.
 */
export function hostSuffixOf(template: string): string | null {
  const parts = template.split(SESSION_PLACEHOLDER);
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
 * The session `hostname` names (the URL's host name: lowercase, no port), or null when it is not
 * one of the gateway's session addresses: not under `suffix`, or a first label that is no
 * session's id, or more than one label in front.
 */
export function sessionOfHost(hostname: string, suffix: string): string | null {
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  return SESSION_LABEL.test(label) ? label : null;
}
