import { isHostUrl, readHostHeaders } from '@consola/runner-protocol';
import createClient from 'openapi-fetch';
import type { SessionApi, SocketVerdict } from '../../application/ports.js';
import type { paths } from './apiContract.js';

/** How long the gateway waits for the API, in milliseconds: a lookup holds a request up. */
export const API_CALL_TIMEOUT_MS = 5000;

/** The most of an API answer the gateway reads, in bytes: a route is short, a check's verdicts longer. */
const ANSWER_MAX_BYTES = 512 * 1024;

/** The JSON in `body`, or undefined when it is over `ANSWER_MAX_BYTES`, or not JSON. */
async function jsonOf(body: ReadableStream<Uint8Array> | null | undefined): Promise<unknown> {
  const reader = body?.getReader();
  if (reader === undefined) return undefined;
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > ANSWER_MAX_BYTES) {
        await reader.cancel();
        return undefined;
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The API's gateway routes (`apps/cloud-api`, "The session gateway"), through an `openapi-fetch`
 * client typed by the API's contract (`apiContract.ts`, generated from its `openapi.json`), with
 * the gateway's secret as bearer token (`GATEWAY_SECRET`). The types do not check what arrives, so
 * every answer is read as the protocol has it too: a route's address is an origin a host listens
 * on (`isHostUrl`) and its headers a host's (`readHostHeaders`), so a wrong answer is no route,
 * and an answer is read up to `ANSWER_MAX_BYTES`. A redirect is never followed, so the secret goes
 * to the API alone. Nothing is logged: not the secret, and not a route's headers.
 */
export function createSessionApi(options: {
  apiUrl: string;
  secret: string;
  timeoutMs?: number;
}): SessionApi {
  const timeoutMs = options.timeoutMs ?? API_CALL_TIMEOUT_MS;
  const client = createClient<paths>({ baseUrl: options.apiUrl });
  const asGateway = () => ({
    headers: { authorization: `Bearer ${options.secret}`, accept: 'application/json' },
    redirect: 'error' as const,
    signal: AbortSignal.timeout(timeoutMs),
    parseAs: 'stream' as const,
  });

  return {
    async route(sessionId) {
      let response: Response;
      try {
        ({ response } = await client.GET('/api/gateway/sessions/{sessionId}/route', {
          params: { path: { sessionId } },
          ...asGateway(),
        }));
      } catch {
        return { kind: 'unavailable' };
      }
      if (response.status === 404) return { kind: 'unknown' };
      if (response.status !== 200) return { kind: 'unavailable' };
      const body = await jsonOf(response.body);
      if (!isRecord(body) || !isHostUrl(body.hostUrl)) return { kind: 'unavailable' };
      const headers = readHostHeaders(body.headers);
      if (!headers.ok) return { kind: 'unavailable' };
      return { kind: 'route', route: { hostUrl: body.hostUrl, headers: headers.value } };
    },

    async checkSockets(checks) {
      const { response } = await client.POST('/api/gateway/sockets/check', {
        body: { sockets: checks.map(({ sessionId, personId }) => ({ sessionId, personId })) },
        ...asGateway(),
      });
      if (response.status !== 200) {
        throw new Error(`the API answered the sockets check ${response.status}`);
      }
      const body = await jsonOf(response.body);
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
