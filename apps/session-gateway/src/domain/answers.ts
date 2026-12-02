import type { PassRefusal } from './pass.js';

/**
 * The gateway's own answers, for what it decides itself. Each carries the CORS headers the host's
 * answers carry (t3's browser API CORS: any origin, no cookies), so the chat's page on another
 * origin can read it, and none is kept by a cache. A refused pass is answered as the host answers
 * one, so t3's unchanged client reads the gateway's refusal as the host's.
 */

/** The methods and headers t3's browser API allows (t3's `httpCors.ts`), as the host answers them. */
export const CORS_ALLOWED_METHODS = ['GET', 'POST', 'OPTIONS'] as const;
export const CORS_ALLOWED_HEADERS = [
  'authorization',
  'b3',
  'traceparent',
  'content-type',
  'dpop',
  'x-t3-orchestration-protocol',
] as const;

const CORS = { 'access-control-allow-origin': '*' } as const;
const NO_STORE = { 'cache-control': 'no-store' } as const;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS, ...NO_STORE, ...headers },
  });

/** A browser's preflight, answered with what the host would allow, for ten minutes. */
export function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS,
      'access-control-allow-methods': CORS_ALLOWED_METHODS.join(', '),
      'access-control-allow-headers': CORS_ALLOWED_HEADERS.join(', '),
      'access-control-max-age': '600',
    },
  });
}

/** The trace id t3's errors carry: the gateway traces nothing, as the host does not. */
const TRACE_ID = 'untraced';

/**
 * A pass the gateway refuses, as the host refuses one: `401` and t3's
 * `EnvironmentAuthInvalidError`, `missing_credential` for none and `invalid_credential` for every
 * other refusal, so t3's client stops on it (blocked, `authentication`) and the chat asks the API
 * for a new pass. The reason is never more than that: not which check failed.
 */
export function passRefused(reason: PassRefusal): Response {
  return json(401, {
    _tag: 'EnvironmentAuthInvalidError',
    code: 'auth_invalid',
    reason: reason === 'missing' ? 'missing_credential' : 'invalid_credential',
    traceId: TRACE_ID,
  });
}

/** No such session here (not one the API holds as running), as the host answers a path it lacks. */
export function notFound(): Response {
  return new Response(null, { status: 404, headers: { ...CORS, ...NO_STORE } });
}

/** The API does not say where the session's host is now: try again shortly. */
export function unavailable(): Response {
  return json(503, { error: 'unavailable' }, { 'retry-after': '2' });
}

/** The session's host did not answer, or answered as no host does. */
export function badGateway(): Response {
  return json(502, { error: 'host_unreachable' });
}

/** A request whose body is over what the gateway relays. */
export function tooLarge(): Response {
  return json(413, { error: 'too_large' });
}

/** Too many lookups of sessions the gateway does not know yet. */
export function tooMany(): Response {
  return json(429, { error: 'too_many_requests' }, { 'retry-after': '1' });
}

/** A request the gateway cannot read as one for a session's host. */
export function badRequest(): Response {
  return json(400, { error: 'invalid_request' });
}

/** The gateway is up, answered to a probe on a host outside every configured gateway suffix. */
export function healthy(): Response {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'content-type': 'application/json', ...NO_STORE },
  });
}

/**
 * The gateway's own answers on an app origin, where a frame loads a saved document (42.45,
 * CON-213): a line of plain text, never script or markup, with no CORS (no page of another origin
 * reads them), and nothing kept by a cache or sniffed as something else. A document itself is
 * answered by `mcpAppDocumentResponse`, never here.
 */
const documentAnswer = (status: number, text: string, headers: Record<string, string> = {}) =>
  new Response(`${text}\n`, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      ...NO_STORE,
      ...headers,
    },
  });

/** No such document here: an address that is no session's, a path that names none, or none kept. */
export function documentNotFound(): Response {
  return documentAnswer(404, 'There is no such app document.');
}

/** A grant the gateway refuses: none, not the API's, for another document, expired. */
export function documentRefused(): Response {
  return documentAnswer(401, 'This app document needs a grant of its own, and this one is not.');
}

/** A method that reads no document. */
export function documentMethodRefused(): Response {
  return documentAnswer(405, 'App documents are only read.', { allow: 'GET' });
}

/** The API did not answer, or the gateway reads as many documents as it may: try again shortly. */
export function documentUnavailable(): Response {
  return documentAnswer(503, 'The app document cannot be read now.', { 'retry-after': '2' });
}

/** Too many documents asked for, for one person. */
export function documentTooMany(): Response {
  return documentAnswer(429, 'Too many app documents were asked for.', { 'retry-after': '1' });
}

/** The API answered with what is not the document its entry names, which is never served. */
export function documentBroken(): Response {
  return documentAnswer(502, 'The app document is not the one its tool saved.');
}

// A sandbox link's origin (42.49, CON-217): the gateway's own answers there are a line of plain
// text, as an app origin's are, never the page's; the rest is the page's own.

/** No such link at this address, or it is not (or no longer) open to the person. */
export function linkNotFound(headers: Record<string, string> = {}): Response {
  return documentAnswer(404, 'There is no such link, or it is not open to you.', headers);
}

/** A grant or cookie that does not open this link, on what is no visit (a form's post, say). */
export function linkRefused(): Response {
  return documentAnswer(401, 'This link needs a grant of its own, and this one is not.');
}

/** A request another site's page sent, which never carries a link's cookie on (`mayReachLink`). */
export function linkForbidden(): Response {
  return documentAnswer(403, 'This link takes requests from its own pages alone.');
}

/** A grant is taken by a visit alone. */
export function linkMethodRefused(): Response {
  return documentAnswer(405, 'A link is opened by visiting it.', { allow: 'GET, HEAD' });
}

export function linkUnavailable(): Response {
  return documentAnswer(503, 'The link cannot be opened now.', { 'retry-after': '2' });
}

export function linkTooMany(): Response {
  return documentAnswer(429, 'Too many requests were made through this link.', {
    'retry-after': '1',
  });
}

export function linkTooLarge(): Response {
  return documentAnswer(413, 'The request is too large for a link.');
}

/** Nothing answered on the link's port in the sandbox. */
export function linkUnreachable(): Response {
  return documentAnswer(502, 'Nothing in the sandbox answered on this link’s port.');
}

/** A redirect the gateway makes itself at a link's origin: no body, no caching, no referrer. */
export function linkRedirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, {
    status: 303,
    headers: { location, 'referrer-policy': 'no-referrer', ...NO_STORE, ...headers },
  });
}
