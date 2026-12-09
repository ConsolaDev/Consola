import {
  SANDBOX_LINK_GRANT_PARAM,
  SANDBOX_LINK_GRANT_TYPE,
  SANDBOX_LINK_PLACEHOLDER as PROTOCOL_LINK_PLACEHOLDER,
  isLinkPort,
  readSandboxLinkGrantClaims,
  sandboxLinkOfLabel,
} from '@consola/runner-protocol';
import type { HostHeaders, SandboxLinkGrantClaims } from '@consola/runner-protocol';
import { EDGE_HEADERS, HOP_BY_HOP, isProxyFamily, REQUEST_ID } from './headers.js';
import { CLOCK_SKEW_SECONDS } from './pass.js';

export type { SandboxLinkGrantClaims } from '@consola/runner-protocol';

/**
 * A sandbox link (42.49, CON-217), as the gateway serves it: a server something in a running
 * session's sandbox runs on a port of its own (a dev server, a preview), reached through the
 * gateway on an origin of the link's own, `SANDBOX_LINKS_URL` with `<session id>-<port>` as the
 * first label of the host (`<id>-<port>.links.<domain>`): never the web app's, a session's address
 * or an app document's origin, and never another link's, so what the page sets and reads is its
 * own. Its content is untrusted: the agent can serve anything there.
 *
 * A person's first visit carries a grant the API signed for them and that link, for a minute
 * (`SANDBOX_LINK_GRANT_PARAM`); the gateway trades it for a cookie of its own on the link's origin
 * (`LINK_COOKIE`), signed by the gateway, which every later request carries. Each request is then
 * judged by the API, live (who may open the link: the session's person, or anyone in its
 * workspace once that person shared it, and nobody once the session ends), and forwarded to the
 * sandbox's port with the sandbox's credential added, which never reaches the browser.
 */

/** What stands for a link's label in the gateway's links address (`SANDBOX_LINKS_URL`). */
export const SANDBOX_LINK_PLACEHOLDER = PROTOCOL_LINK_PLACEHOLDER;

/** A link, as its host names it: the running session and the port in its sandbox. */
export type SandboxLinkAddress = { readonly sessionId: string; readonly port: number };

/**
 * The link `hostname` names (the URL's host name: lowercase, no port), or null when it is not one
 * of the gateway's links: not under `suffix`, or a first label that is no link's
 * (`sandboxLinkOfLabel`; a label holds no dot).
 */
export function sandboxLinkOfHost(hostname: string, suffix: string): SandboxLinkAddress | null {
  if (!hostname.endsWith(suffix)) return null;
  return sandboxLinkOfLabel(hostname.slice(0, -suffix.length));
}

/**
 * Reads a link's grant whose signature was checked: its JWS header's `typ` is
 * `SANDBOX_LINK_GRANT_TYPE`, and its payload the protocol's claims. Null for anything that is no
 * link's grant, a pass and an app document's grant included.
 */
export function readLinkGrant(typ: unknown, payload: unknown): SandboxLinkGrantClaims | null {
  if (typ !== SANDBOX_LINK_GRANT_TYPE) return null;
  const read = readSandboxLinkGrantClaims(payload);
  return read.ok ? read.value : null;
}

/**
 * Why a link's grant was refused: not one the API signed, or no link's (`invalid`); for another
 * session (`wrong-session`) or another port (`wrong-port`) than the address's; past its `exp`
 * (`expired`); issued ahead of the clock (`not-yet-valid`). The browser is told none of them.
 */
export type LinkGrantRefusal =
  | 'invalid'
  | 'wrong-session'
  | 'wrong-port'
  | 'expired'
  | 'not-yet-valid';

/** Judges a link's grant for the link an address names, as a pass is judged. */
export function judgeLinkGrant(
  claims: SandboxLinkGrantClaims,
  link: SandboxLinkAddress,
  nowSeconds: number,
): { ok: true } | { ok: false; reason: LinkGrantRefusal } {
  if (claims.sid !== link.sessionId) return { ok: false, reason: 'wrong-session' };
  if (claims.port !== link.port) return { ok: false, reason: 'wrong-port' };
  if (claims.exp <= nowSeconds) return { ok: false, reason: 'expired' };
  if (claims.iat > nowSeconds + CLOCK_SKEW_SECONDS) return { ok: false, reason: 'not-yet-valid' };
  return { ok: true };
}

/**
 * The gateway's cookie on a link's origin. `__Host-`: the browser takes it only `Secure`, with
 * `Path=/` and no `Domain`, so it is the link's host's alone, and a page of another link cannot
 * set one for it. `HttpOnly`, so the page's script never reads it.
 */
export const LINK_COOKIE = '__Host-consola-link';

/** How long a link's cookie lives: an hour, after which the next visit asks for a grant again. */
export const LINK_COOKIE_SECONDS = 60 * 60;

/** The most cookies of that name a request's `Cookie` header is tried for. */
export const LINK_COOKIE_TRIES = 4;

/** What the gateway's cookie says: which link, for whom, until when (whole seconds). */
export type LinkCookieClaims = {
  readonly sid: string;
  readonly port: number;
  readonly sub: string;
  readonly exp: number;
};

/** The claims of a new cookie for `personId` on `link`, from now. */
export function linkCookieClaims(
  link: SandboxLinkAddress,
  personId: string,
  nowSeconds: number,
): LinkCookieClaims {
  return {
    sid: link.sessionId,
    port: link.port,
    sub: personId,
    exp: nowSeconds + LINK_COOKIE_SECONDS,
  };
}

const ID_MAX = 256;
const isId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= ID_MAX;

/** Reads a cookie's claims (after its signature checked): exactly the four, strictly. */
export function readLinkCookieClaims(value: unknown): LinkCookieClaims | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  const keys = Object.keys(fields).sort();
  if (keys.join(',') !== 'exp,port,sid,sub') return null;
  const { sid, port, sub, exp } = fields;
  if (!isId(sid) || !isId(sub) || !isLinkPort(port)) return null;
  if (typeof exp !== 'number' || !Number.isInteger(exp) || exp <= 0) return null;
  return { sid, port, sub, exp };
}

/** Whether a cookie's claims let its person in at `link` now. */
export function judgeLinkCookie(
  claims: LinkCookieClaims,
  link: SandboxLinkAddress,
  nowSeconds: number,
): boolean {
  return claims.sid === link.sessionId && claims.port === link.port && claims.exp > nowSeconds;
}

/** The `Set-Cookie` that gives a person a link's cookie. */
export const setLinkCookie = (value: string): string =>
  `${LINK_COOKIE}=${value}; Path=/; Max-Age=${LINK_COOKIE_SECONDS}; HttpOnly; Secure; SameSite=Lax`;

/** The `Set-Cookie` that takes it away: the link is not (or no longer) open to them. */
export const CLEAR_LINK_COOKIE = `${LINK_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/** The pairs of a `Cookie` header, as `name=value` text split on `;`. */
const cookiePairs = (header: string): string[] =>
  header
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => pair !== '');

const nameOf = (pair: string): string => {
  const at = pair.indexOf('=');
  return (at === -1 ? pair : pair.slice(0, at)).trim();
};

/**
 * The values of every cookie named exactly `LINK_COOKIE` in a request's `Cookie` header, at most
 * `LINK_COOKIE_TRIES`: the gateway's own, which a page's script cannot replace (`HttpOnly`).
 */
export function linkCookieValues(header: string | null): string[] {
  if (header === null) return [];
  return cookiePairs(header)
    .filter((pair) => nameOf(pair) === LINK_COOKIE)
    .map((pair) => pair.slice(pair.indexOf('=') + 1).trim())
    .slice(0, LINK_COOKIE_TRIES);
}

/** Whether a cookie's name is the gateway's, in any case. */
const isGatewayCookie = (name: string): boolean => name.toLowerCase() === LINK_COOKIE.toLowerCase();

/**
 * A request's `Cookie` header without the gateway's cookie, so the person's credential never
 * reaches the sandbox; the page's own cookies stay. Null when nothing is left.
 */
export function withoutLinkCookie(header: string | null): string | null {
  if (header === null) return null;
  const kept = cookiePairs(header).filter((pair) => !isGatewayCookie(nameOf(pair)));
  return kept.length === 0 ? null : kept.join('; ');
}

/**
 * The `Set-Cookie` values of a link's answer the browser may have: none that names the gateway's
 * cookie (the page cannot replace its credential with one of its own) and none with a `Domain`
 * attribute (which would set it on every link's host, another session's included); the rest, the
 * page's own cookies on its own origin, as they came.
 */
export function keptSetCookies(cookies: readonly string[]): string[] {
  return cookies.filter((cookie) => {
    const [pair = '', ...attributes] = cookie.split(';');
    const name = nameOf(pair);
    // A cookie with no name is sent back as its value alone, which can read as `name=value`: one
    // of `=__Host-consola-link=x` comes back looking like the gateway's.
    if (name === '' || isGatewayCookie(name)) return false;
    return !attributes.some((attribute) => nameOf(attribute).toLowerCase() === 'domain');
  });
}

/**
 * The origin a request says it was sent from: its `Origin`, or, with none, its `Referer`'s. Null
 * when neither names an http or https origin (`Origin: null`, an opaque one, included).
 */
function senderOf(headers: Headers): URL | null {
  const origin = headers.get('origin');
  const text = origin ?? headers.get('referer');
  if (text === null || text === 'null') return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Whether a request may reach `link` with the gateway's cookie on it. Every link's origin is one
 * site with every other's (`*.links.<domain>`, unless that is on the Public Suffix List), so
 * `SameSite=Lax` lets one link's page send another link's cookie: a page of one session's sandbox
 * could post, as the person, to another session's link. So a request goes on only when the browser
 * says it came from the link's own origin or from no page at all (`Sec-Fetch-Site` `same-origin`
 * or `none`, or no fetch metadata, as an older browser sends), when it is a top-level visit (a
 * `GET` or `HEAD` navigation of the window itself, `Sec-Fetch-Dest: document`, which carries the
 * person to the page and is the page's to answer; never a frame, in which another link's page
 * could lay its own over the link's and time the person's press), or when it was sent from a link
 * of the same session (a page on one port calling, or framing, its own server on another, by
 * `Origin`, or by `Referer` without one). Everything else, a page of another session included, is
 * refused before anything reaches a sandbox.
 */
export function mayReachLink(
  method: string,
  headers: Headers,
  link: SandboxLinkAddress,
  suffix: string,
): boolean {
  const site = headers.get('sec-fetch-site');
  if (site === null || site === 'same-origin' || site === 'none') return true;
  const topLevel = (headers.get('sec-fetch-dest') ?? 'document') === 'document';
  if (
    (method === 'GET' || method === 'HEAD') &&
    headers.get('sec-fetch-mode') === 'navigate' &&
    topLevel
  ) {
    return true;
  }
  const sender = senderOf(headers);
  if (sender === null) return false;
  const from = sandboxLinkOfHost(sender.hostname, suffix);
  return from !== null && from.sessionId === link.sessionId;
}

/**
 * Headers a hop, a proxy or the edge sets, never the browser's to send on (a link's page is
 * untrusted code), and the gateway's request id.
 */
const NEVER_TOWARD_LINK = new Set<string>([
  ...HOP_BY_HOP,
  'host',
  'content-length',
  'cookie',
  'accept-encoding',
  'forwarded',
  'x-real-ip',
  ...EDGE_HEADERS,
  REQUEST_ID,
]);

/** The headers a `Connection` header names, which are the hop's too. */
function connectionListed(headers: Headers): Set<string> {
  return new Set(
    (headers.get('connection') ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ''),
  );
}

/**
 * What a request to a link carries to the sandbox's port: the browser's end-to-end headers, its
 * cookies but the gateway's, and the sandbox's own headers (its credential); never a hop's, a
 * proxy's or the browser's `accept-encoding` (the gateway asks for the body as it is).
 */
export function towardLink(incoming: Headers, sandbox: HostHeaders): Headers {
  const listed = connectionListed(incoming);
  const headers = new Headers();
  for (const [name, value] of incoming) {
    if (NEVER_TOWARD_LINK.has(name) || listed.has(name) || isProxyFamily(name)) {
      continue;
    }
    headers.set(name, value);
  }
  const cookie = withoutLinkCookie(incoming.get('cookie'));
  if (cookie !== null) headers.set('cookie', cookie);
  for (const [name, value] of Object.entries(sandbox)) headers.set(name, value);
  headers.set('accept-encoding', 'identity');
  return headers;
}

/** What never comes back from a link: a hop's headers, the server's, the provider's. */
const NEVER_FROM_LINK = new Set<string>([
  ...HOP_BY_HOP,
  'content-length',
  'content-encoding',
  'set-cookie',
  'server',
  'via',
  'alt-svc',
]);

/**
 * An absolute `Location` on the sandbox's own origin, as the path it names on the link's (the
 * browser reads it against the link's origin); any other, as it came. The sandbox's address never
 * reaches the browser this way.
 */
export function linkLocation(location: string, sandboxOrigin: string): string {
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return location;
  }
  return url.origin === sandboxOrigin ? samePlace(url) : location;
}

/** A URL's path and query as a path of the same origin: never `//…`, which would name a host. */
export function samePlace(url: URL): string {
  return `/${url.pathname.replace(/^\/+/, '')}${url.search}${url.hash}`;
}

/**
 * What a link's answer carries back: its end-to-end headers, its page's own cookies
 * (`keptSetCookies`), and its `Location` on the link's origin (`linkLocation`); never a hop's, the
 * server's or the provider's (`e2b-*`, `x-e2b-*`).
 */
export function fromLink(answer: Headers, sandboxOrigin: string): Headers {
  const listed = connectionListed(answer);
  const headers = new Headers();
  for (const [name, value] of answer) {
    if (
      NEVER_FROM_LINK.has(name) ||
      listed.has(name) ||
      name.startsWith('e2b') ||
      name.startsWith('x-e2b')
    ) {
      continue;
    }
    headers.set(name, name === 'location' ? linkLocation(value, sandboxOrigin) : value);
  }
  for (const cookie of keptSetCookies(answer.getSetCookie())) headers.append('set-cookie', cookie);
  return headers;
}

/** Where a first visit goes once it has its cookie: the same place, without the grant. */
export function withoutGrant(url: URL): string {
  const next = new URL(url.href);
  next.searchParams.delete(SANDBOX_LINK_GRANT_PARAM);
  return samePlace(next);
}

/**
 * Where a visit with no cookie is sent: the web app's page for the link, which asks the API for a
 * grant for whoever is signed in there, and comes back with it.
 */
export const grantPage = (webOrigin: string, link: SandboxLinkAddress): string =>
  `${webOrigin}/#/links/${encodeURIComponent(link.sessionId)}/${link.port}`;
