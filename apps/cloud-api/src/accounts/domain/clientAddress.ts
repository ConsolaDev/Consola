/**
 * The proxies always trusted to say who a request came from: those on this machine, such as Vite's
 * in development. Any other is the deployment's to name (`TRUSTED_PROXIES`).
 */
export const LOOPBACK_PROXIES = ['127.0.0.0/8', '::1'] as const;

/** An IPv4 address as a socket that takes both kinds writes it. */
const IPV4_AS_IPV6 = /^::ffff:(?=\d+\.)/i;

/** A connection's other end as a plain address: IPv4 as IPv4, and IPv6 with no zone (`%eth0`). */
const plainAddress = (remote: string): string =>
  remote.replace(/%.*$/, '').replace(IPV4_AS_IPV6, '');

/**
 * The `x-forwarded-for` Better Auth reads a request's client from, or null for none.
 *
 * Better Auth walks the header from its right end, past the trusted proxies, and takes the first
 * address it does not trust. It never sees the connection itself, so `carried`, what the request
 * came with, is followed here by `peer`, the address at the other end of its connection, which no
 * caller can choose. A caller that is no trusted proxy is then the client, whatever it wrote; a
 * trusted proxy's word counts, as far back as the proxies it names are trusted too.
 *
 * With no peer to name (its connection is gone already), what it carried proves nothing, so there
 * is no header: the request then shares one limit with every other that has no client.
 */
export function forwardedFor(carried: string | null, peer: string | null): string | null {
  const address = plainAddress(peer ?? '');
  if (address === '') return null;
  const written = carried?.trim() ?? '';
  return written === '' ? address : `${written}, ${address}`;
}
