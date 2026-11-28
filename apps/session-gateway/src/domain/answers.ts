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
