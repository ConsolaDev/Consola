/**
 * What a request to a session's address is, as the session's host serves it
 * (`packages/host/src/adapters/hostHttp.ts`, and the socket's tickets in
 * `packages/host/src/session/adapters/socketTickets.ts`): t3's client reads the
 * environment's descriptor with no credential, asks for a socket ticket with the pass as its
 * bearer token, opens the socket with that ticket in its URL, and reads its session and the
 * thread with the pass again. Every other request the host answers takes the pass too.
 *
 * So only two requests go through with no pass, routed by the host name alone: the descriptor,
 * and a socket's upgrade with a ticket, which the host checks. A browser's preflight is answered
 * by the gateway itself and never reaches the host.
 */

/** The environment's descriptor, which t3 serves to anyone. */
export const DESCRIPTOR_PATH = '/.well-known/consola/environment';
/** The host's socket, opened with a ticket in `TICKET_PARAM`. */
export const SOCKET_PATH = '/ws';
/** Where t3's client asks for a socket ticket, with the pass as its bearer token. */
export const TICKET_PATH = '/api/auth/websocket-ticket/rpc';
/** The query parameter t3's client puts a socket's ticket in. */
export const TICKET_PARAM = 'wsTicket';
/** A pass is never taken in a URL: the host refuses one there, and so does the gateway. */
export const PASS_PARAM = 'pass';

/**
 * How the gateway treats a request that is no socket's upgrade:
 *
 * - `preflight`: a browser's CORS check (`OPTIONS`), answered by the gateway;
 * - `descriptor`: `GET` of the descriptor, forwarded with no pass;
 * - `with-pass`: anything else, forwarded only with a pass for the address's session.
 */
export type RequestKind = 'preflight' | 'descriptor' | 'with-pass';

export function kindOf(method: string, pathname: string): RequestKind {
  if (method === 'OPTIONS') return 'preflight';
  if (method === 'GET' && pathname === DESCRIPTOR_PATH) return 'descriptor';
  return 'with-pass';
}
