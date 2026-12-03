import type { HttpBindings } from '@hono/node-server';
import { forwardedFor } from '../../domain/clientAddress.js';

const HEADER = 'x-forwarded-for';

/** What `@hono/node-server` hands each request it took off a socket; nothing in process. */
export type Connection = Partial<Pick<HttpBindings, 'incoming'>> | undefined;

/**
 * Makes `request` say where it came from, as Better Auth reads it: its connection's own address at
 * the end of `x-forwarded-for` (`forwardedFor`), or no such header when that is not known. A
 * request that came off no socket (a test's, made in process) has no connection, and stays as it
 * is.
 *
 * The header is changed on the request itself, whose `headers` is one object for its whole life.
 * Never a new request: making one takes the body out of `@hono/node-server`'s hands, which then
 * cannot clear a body nobody read and ends the connection half a second after the answer, with
 * whatever a proxy has sent on it since. It would also turn TRACE into GET.
 */
export function addClientAddress(request: Request, connection: Connection): void {
  const incoming = connection?.incoming;
  if (incoming === undefined) return;
  const { headers } = request;
  const chain = forwardedFor(headers.get(HEADER), incoming.socket.remoteAddress ?? null);
  if (chain === null) headers.delete(HEADER);
  else headers.set(HEADER, chain);
}
