import { isHostUrl, readHostHeaders } from '@consola/runner-protocol';
import type { SessionApi, SocketVerdict } from '../../application/ports.js';

/** How long the gateway waits for the API, in milliseconds: a lookup holds a request up. */
export const API_CALL_TIMEOUT_MS = 5000;

/** The most of an API answer the gateway reads, in bytes: a route is short, a check's verdicts longer. */
const ANSWER_MAX_BYTES = 512 * 1024;

/** The answer's JSON, or undefined when it is too long, or not JSON. */
async function jsonOf(response: Response): Promise<unknown> {
  const length = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(length) && length > ANSWER_MAX_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const text = await response.text().catch(() => null);
  if (text === null || text.length > ANSWER_MAX_BYTES) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The API's gateway routes (`apps/cloud-api`, "The session gateway"), over `fetch`, with the
 * gateway's secret as bearer token (`GATEWAY_SECRET`). Every answer is read as the protocol has
 * it: a route's address is an origin a host listens on (`isHostUrl`) and its headers a host's
 * (`readHostHeaders`), so a wrong answer is no route. A redirect is never followed, so the secret
 * goes to the API alone. Nothing is logged: not the secret, and not a route's headers.
 */
export function createSessionApi(options: {
  apiUrl: string;
  secret: string;
  timeoutMs?: number;
}): SessionApi {
  const timeoutMs = options.timeoutMs ?? API_CALL_TIMEOUT_MS;
  const authorization = `Bearer ${options.secret}`;

  const call = (path: string, init: { method?: string; body?: string } = {}) =>
    fetch(new URL(path, options.apiUrl), {
      ...init,
      headers: {
        authorization,
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });

  return {
    async route(sessionId) {
      let response: Response;
      try {
        response = await call(`/api/gateway/sessions/${encodeURIComponent(sessionId)}/route`);
      } catch {
        return { kind: 'unavailable' };
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: 'unknown' };
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: 'unavailable' };
      }
      const body = await jsonOf(response);
      if (!isRecord(body) || !isHostUrl(body.hostUrl)) return { kind: 'unavailable' };
      const headers = readHostHeaders(body.headers);
      if (!headers.ok) return { kind: 'unavailable' };
      return { kind: 'route', route: { hostUrl: body.hostUrl, headers: headers.value } };
    },

    async checkSockets(checks) {
      const response = await call('/api/gateway/sockets/check', {
        method: 'POST',
        body: JSON.stringify({ sockets: checks }),
      });
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`the API answered the sockets check ${response.status}`);
      }
      const body = await jsonOf(response);
      if (!isRecord(body) || !Array.isArray(body.sockets)) {
        throw new Error('the API answered the sockets check with something else');
      }
      const verdicts: SocketVerdict[] = [];
      for (const each of body.sockets as unknown[]) {
        if (
          !isRecord(each) ||
          typeof each.sessionId !== 'string' ||
          typeof each.personId !== 'string' ||
          typeof each.keep !== 'boolean'
        ) {
          throw new Error('the API answered the sockets check with something else');
        }
        verdicts.push({ sessionId: each.sessionId, personId: each.personId, keep: each.keep });
      }
      return verdicts;
    },
  };
}
