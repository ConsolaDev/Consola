/**
 * Which host addresses a pass may go to. The pass travels as the ticket request's bearer header,
 * so the address decides where it goes: an `https:` origin, or `http:` on loopback alone (over
 * plain HTTP anywhere else the pass would cross the network in clear). Only an origin is taken, as
 * `@consola/agent-ui`'s `hostAddress.ts` keeps only one: an address with a path, a query, a
 * fragment or user info is refused rather than cut down, since it is not what the app was given
 * (a session gateway names a session by its host name, never by a path), and neither is a socket's
 * own `ws:` or `wss:` address. An address the app says is the session gateway's must also name the
 * session in its host name as the gateway reads it (`apps/session-gateway`'s
 * `domain/sessionHost.ts`): `<session id>-<tag>.<the gateway's domain>`, the tag 20 lowercase hex
 * characters, the API's signature of the id, which the gateway checks.
 *
 * A refusal names the rule broken, never the address, which may carry a credential (user info, a
 * query) that the app should not have put there.
 */
import * as Result from 'effect/Result';

/** Why an address is refused. */
export type HostAddressRefusal =
  /** Not a URL. */
  | 'not-a-url'
  /** Not `http:` or `https:` (a socket's `ws:` or `wss:` among them). */
  | 'not-http'
  /** `http:` off loopback, where the pass would cross the network in clear. */
  | 'plain-http-off-loopback'
  /** More than an origin: a path, a query, a fragment or user info. */
  | 'not-an-origin'
  /** Said to be the session gateway's, but its host name names no session, or another one. */
  | 'not-the-session-gateway-address';

export interface HostAddressOptions {
  /**
   * The session the address must name when it is the session gateway's (the app says so), or
   * absent for a host's own address (a sandbox's, a test host's).
   */
  readonly gatewaySessionId?: string;
}

/** The tag after a session's id in its gateway address: 20 lowercase hex characters. */
const GATEWAY_TAG = /^[0-9a-f]{20}$/;

/**
 * Whether `hostname` (a URL's: lowercase, IPv6 in brackets) is this machine: `localhost` and every
 * name under it (browsers send `*.localhost` to loopback with no DNS, which the session gateway's
 * development addresses rely on), `127.0.0.0/8`, and `[::1]`.
 */
export const isLoopbackHost = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname.endsWith('.localhost') ||
  hostname === '[::1]' ||
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);

/**
 * Whether `hostname` is the session gateway's address for `sessionId`: a first label of the
 * session's id, a dash and a tag, under at least one more label. Whether the tag is the API's is
 * the gateway's to say.
 */
const namesGatewaySession = (hostname: string, sessionId: string): boolean => {
  const dot = hostname.indexOf('.');
  if (dot <= 0 || dot === hostname.length - 1) return false;
  const label = hostname.slice(0, dot);
  const prefix = `${sessionId}-`;
  return label.startsWith(prefix) && GATEWAY_TAG.test(label.slice(prefix.length));
};

/**
 * The origin of the host at `address` (`http(s)://host[:port]`), or why the address is refused.
 */
export const readHostAddress = (
  address: string,
  options: HostAddressOptions = {},
): Result.Result<string, HostAddressRefusal> => {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return Result.fail('not-a-url');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return Result.fail('not-http');
  // `new URL` drops an empty query or fragment, so the address is compared as written too.
  if (
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    address.includes('?') ||
    address.includes('#')
  ) {
    return Result.fail('not-an-origin');
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    return Result.fail('plain-http-off-loopback');
  }
  if (
    options.gatewaySessionId !== undefined &&
    !namesGatewaySession(url.hostname, options.gatewaySessionId)
  ) {
    return Result.fail('not-the-session-gateway-address');
  }
  return Result.succeed(url.origin);
};
