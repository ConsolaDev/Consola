import {
  CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES,
  isHostUrl,
  readConversationRecordAppDocument,
  readHostHeaders,
} from '@consola/runner-protocol';
import createClient from 'openapi-fetch';
import type {
  AppDocuments,
  SandboxLinks,
  SessionApi,
  SocketVerdict,
} from '../../application/ports.js';
import { appDocumentMismatch } from '../../domain/appDocuments.js';
import type { paths } from './apiContract.js';

/** How long the gateway waits for the API, in milliseconds: a lookup holds a request up. */
export const API_CALL_TIMEOUT_MS = 5000;

/** The most of an API answer the gateway reads, in bytes: a route is short, a check's verdicts longer. */
const ANSWER_MAX_BYTES = 512 * 1024;

/**
 * The most of a saved app document's answer the gateway reads, in bytes: the largest document a
 * record keeps, its JSON escapes at their worst (six bytes a character), and room for its entry.
 */
const DOCUMENT_ANSWER_MAX_BYTES = 6 * CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES + 64 * 1024;

/** The JSON in `body`, or undefined when it is over `maxBytes`, or not JSON. */
async function jsonOf(
  body: ReadableStream<Uint8Array> | null | undefined,
  maxBytes = ANSWER_MAX_BYTES,
): Promise<unknown> {
  const reader = body?.getReader();
  if (reader === undefined) return undefined;
  // `ignoreBOM`: an answer never starts with one, and nothing it carries loses one.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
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

/** The SHA-256 of `bytes`, in lowercase hex, with WebCrypto. */
async function sha256Of(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The API's saved app documents (`GET /api/gateway/sessions/{sessionId}/app-documents/{attachmentId}`),
 * for the person a grant names (`personId`, which the API checks still sees the session, live), as
 * `createSessionApi` asks the API, with the gateway's secret, never following a redirect. An
 * answer is read up to `DOCUMENT_ANSWER_MAX_BYTES`, its entry as the record's frame reads one
 * (`readConversationRecordAppDocument`), and its text checked against the entry before it is
 * handed on (`appDocumentMismatch`, with WebCrypto's SHA-256 of its UTF-8): what is not the
 * document the entry names is `refused`, never served. Nothing is logged: not the secret, and not
 * a byte of the document.
 */
export function createAppDocuments(options: {
  apiUrl: string;
  secret: string;
  timeoutMs?: number;
}): AppDocuments {
  const timeoutMs = options.timeoutMs ?? API_CALL_TIMEOUT_MS;
  const client = createClient<paths>({ baseUrl: options.apiUrl });
  return {
    async appDocument(sessionId, attachmentId, personId) {
      let response: Response;
      try {
        ({ response } = await client.GET(
          '/api/gateway/sessions/{sessionId}/app-documents/{attachmentId}',
          {
            params: { path: { sessionId, attachmentId }, query: { personId } },
            headers: { authorization: `Bearer ${options.secret}`, accept: 'application/json' },
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
            parseAs: 'stream',
          },
        ));
      } catch {
        return { kind: 'unavailable' };
      }
      if (response.status === 404) return { kind: 'unknown' };
      if (response.status !== 200) return { kind: 'unavailable' };
      const body = await jsonOf(response.body, DOCUMENT_ANSWER_MAX_BYTES);
      if (!isRecord(body) || typeof body.text !== 'string') return { kind: 'unavailable' };
      const { text, ...fields } = body;
      const entry = readConversationRecordAppDocument(fields);
      if (!entry.ok) return { kind: 'refused', reason: `its entry: ${entry.reason}` };
      if (entry.value.attachmentId !== attachmentId) {
        return { kind: 'refused', reason: "it is another attachment's" };
      }
      const bytes = new TextEncoder().encode(text);
      const mismatch = appDocumentMismatch(entry.value, bytes.byteLength, await sha256Of(bytes));
      if (mismatch !== null) return { kind: 'refused', reason: mismatch };
      return { kind: 'document', document: { entry: entry.value, html: text } };
    },
  };
}

/**
 * The API's gateway routes (`apps/cloud-api`, "The session gateway"), through an `openapi-fetch`
 * client typed by the API's contract (`apiContract.ts`, generated from its `openapi.json`), with
 * the gateway's secret as bearer token (`GATEWAY_SECRET`). The types do not check what arrives, so
 * every answer is read as the protocol has it too: a route's address is an origin a host listens
 * on (`isHostUrl`) and its headers a host's (`readHostHeaders`), so a wrong answer is no route,
 * and an answer is read up to `ANSWER_MAX_BYTES`. A redirect is never followed, so the secret goes
 * to the API alone. Nothing is logged: not the secret, and not a route's headers.
 */
/**
 * Sandbox links (42.49, CON-217), from the API's gateway route
 * (`GET /api/gateway/sessions/{sessionId}/links/{port}?personId=…`, the `SandboxLinks` port): a
 * link's address and the headers its sandbox needs, answered only while the session runs and the
 * person may open the link, which the API reads live. The answer is read strictly: an address
 * that is no origin, or headers no host takes, are no route (`unavailable`). A 404 is `refused`,
 * whatever the reason; anything else, or no answer within the timeout, `unavailable`. Its headers
 * are a credential: nothing here logs them.
 */
export function createSandboxLinks(options: {
  apiUrl: string;
  secret: string;
  timeoutMs?: number;
}): SandboxLinks {
  const timeoutMs = options.timeoutMs ?? API_CALL_TIMEOUT_MS;
  const client = createClient<paths>({ baseUrl: options.apiUrl });
  return {
    async route(sessionId, port, personId) {
      let response: Response;
      try {
        ({ response } = await client.GET('/api/gateway/sessions/{sessionId}/links/{port}', {
          params: { path: { sessionId, port: String(port) }, query: { personId } },
          headers: { authorization: `Bearer ${options.secret}`, accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          parseAs: 'stream',
        }));
      } catch {
        return { kind: 'unavailable' };
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: 'refused' };
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: 'unavailable' };
      }
      const body = await jsonOf(response.body);
      if (!isRecord(body) || !isHostUrl(body.url)) return { kind: 'unavailable' };
      const headers = readHostHeaders(body.headers);
      if (!headers.ok) return { kind: 'unavailable' };
      return { kind: 'link', route: { url: body.url, headers: headers.value } };
    },
  };
}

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
