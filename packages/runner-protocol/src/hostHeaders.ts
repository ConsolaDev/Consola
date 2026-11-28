import { isRecord, read, refused } from './read.js';
import type { ReadResult } from './read.js';

/**
 * What every request to a session's host must carry, beside its own headers, to reach the
 * host through its sandbox's provider: a locked sandbox's credential (E2B's traffic token), as
 * `@consola/sandbox`'s `exposePort` names it. The runner reports them with the host's address,
 * and whatever calls the host adds them: the cell for a follow-up, the session gateway for a
 * browser. A value is a credential: it never reaches a browser or a log.
 */
export type HostHeaders = Readonly<Record<string, string>>;

/** How many headers a host may need. A provider's credential is one or a few, never a list. */
export const HOST_HEADERS_MAX = 4;

/** Lowercase, as HTTP/2 sends every name. */
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Visible ASCII, spaces only inside, at most 1024 characters: no line break can end it early. */
const VALUE = /^[\x21-\x7e](?:[\x20-\x7e]{0,1022}[\x21-\x7e])?$/;

/**
 * Headers a client or a proxy sets for itself, or that carry someone else's credential. None
 * may be a host's: adding it would replace the caller's own (the pass rides in `authorization`).
 */
const RESERVED = new Set([
  'authorization',
  'connection',
  'content-length',
  'content-type',
  'cookie',
  'expect',
  'forwarded',
  'host',
  'keep-alive',
  'origin',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const RESERVED_PREFIXES = ['proxy-', 'sec-', 'x-forwarded-'];

const isReserved = (name: string): boolean =>
  RESERVED.has(name) || RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix));

/**
 * Reads a host's headers: an object of at most `HOST_HEADERS_MAX` lowercase names, none a
 * client sets for itself, each with a value a header can carry. A reason never names a header or
 * its value, since either may be the other side's mistake with a credential in it.
 */
export function readHostHeaders(value: unknown, field = 'hostHeaders'): ReadResult<HostHeaders> {
  if (!isRecord(value)) return refused(`\`${field}\` is not an object of headers`);
  const entries = Object.entries(value);
  if (entries.length > HOST_HEADERS_MAX) {
    return refused(`\`${field}\` holds more than ${HOST_HEADERS_MAX} headers`);
  }
  const headers: Record<string, string> = {};
  for (const [name, header] of entries) {
    if (!NAME.test(name) || isReserved(name)) {
      return refused(`\`${field}\` names a header a host's headers may not name`);
    }
    if (typeof header !== 'string' || !VALUE.test(header)) {
      return refused(`\`${field}\` holds a value no header can carry`);
    }
    headers[name] = header;
  }
  return read(headers);
}

/** Whether `value` is a host's headers, as `readHostHeaders` reads them. */
export function isHostHeaders(value: unknown): value is HostHeaders {
  return readHostHeaders(value).ok;
}
