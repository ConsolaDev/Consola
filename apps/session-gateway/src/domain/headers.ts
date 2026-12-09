import type { HostHeaders } from '@consola/runner-protocol';

/**
 * Which headers cross the gateway, each way. A request reaches the host with the browser's own
 * end-to-end headers (the pass among them) and the ones its sandbox needs (`HostHeaders`, a
 * locked sandbox's credential), never a browser's cookies, a hop's headers or the gateway's own.
 * An answer reaches the browser without the hop's headers and nothing that names where the
 * sandbox runs.
 */

/** Headers that belong to one connection, never forwarded (RFC 9110 §7.6.1), with the proxies'. */
export const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
] as const;

/**
 * The request's id, which the gateway's logs carry and its answers name: the browser's own, or
 * one the gateway made. It is the gateway's, and never reaches a sandbox.
 */
export const REQUEST_ID = 'x-request-id';

/**
 * What the edge (Cloudflare) and Cloud Run add to a request, beside the `cf-*` family
 * (`isProxyFamily`). None of it may reach a sandbox, whose host and link pages are untrusted code:
 * `cf-connecting-ip` is the person's address, and `x-serverless-authorization`, signature stripped,
 * still carries the edge account's claims.
 */
export const EDGE_HEADERS = [
  'x-serverless-authorization',
  'x-cloud-trace-context',
  'cdn-loop',
] as const;

/** Whether `name` is of a family only proxies send: `x-forwarded-*`, and the edge's `cf-*`. */
export const isProxyFamily = (name: string): boolean =>
  name.startsWith('x-forwarded-') || name.startsWith('cf-');

/** The names a `Connection` header lists, which are this hop's too. */
function connectionListed(headers: Headers): Set<string> {
  return new Set(
    (headers.get('connection') ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ''),
  );
}

/**
 * Headers a request never carries to the host: the hop's; the address the browser asked for
 * (`host`, which the gateway's request names for itself) and the body's length, which the
 * gateway's request states again; a browser's cookies, which are no host's; what the browser
 * accepts compressed, since the gateway asks for the body as it is; what a proxy says of the
 * client, which the host has no use for, and what the edge adds (`EDGE_HEADERS`); and the
 * request's id (`REQUEST_ID`), the gateway's own.
 */
const NEVER_TOWARD_HOST = new Set<string>([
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

/**
 * The request's headers as the host gets them: the browser's end-to-end ones, then the ones its
 * sandbox needs, which no browser header can stand for (the protocol keeps their names from
 * clashing with a request's own). The body is asked for as it is (`accept-encoding: identity`),
 * so what the gateway relays is what the host sent.
 */
export function towardHost(incoming: Headers, sandbox: HostHeaders): Headers {
  const listed = connectionListed(incoming);
  const headers = new Headers();
  for (const [name, value] of incoming) {
    if (NEVER_TOWARD_HOST.has(name) || listed.has(name) || isProxyFamily(name)) {
      continue;
    }
    headers.set(name, value);
  }
  for (const [name, value] of Object.entries(sandbox)) headers.set(name, value);
  headers.set('accept-encoding', 'identity');
  return headers;
}

/**
 * Headers an answer never carries to the browser: the hop's; its length and encoding, which the
 * gateway's own answer states as it relays the body; cookies, which no host sets for the
 * gateway's addresses; and what names the machine in front of the sandbox (`server`, `via`,
 * `alt-svc`, and the sandbox provider's own, `e2b-*` and `x-e2b-*`), so the browser never learns
 * where the sandbox runs.
 */
const NEVER_TOWARD_BROWSER = new Set<string>([
  ...HOP_BY_HOP,
  'content-length',
  'content-encoding',
  'set-cookie',
  'server',
  'via',
  'alt-svc',
]);

export function towardBrowser(answer: Headers): Headers {
  const listed = connectionListed(answer);
  const headers = new Headers();
  for (const [name, value] of answer) {
    if (
      NEVER_TOWARD_BROWSER.has(name) ||
      listed.has(name) ||
      name.startsWith('e2b') ||
      name.startsWith('x-e2b')
    ) {
      continue;
    }
    headers.set(name, value);
  }
  return headers;
}
