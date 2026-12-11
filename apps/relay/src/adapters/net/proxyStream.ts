import { isIP } from 'node:net';
import { Agent, request as undiciRequest } from 'undici';
import type { Dispatcher } from 'undici';
import type {
  ProxyStream,
  ProxyStreamRequest,
  ProxyStreamResponse,
} from '../../application/ports.js';
import { LIMITS } from '../../domain/limits.js';
import { Refused } from '../../domain/refused.js';
import { RequestBodyTooLarge } from '../../domain/sessionProxy.js';
import {
  LOOPBACK_NAMES,
  NO_BODY,
  checkAddresses,
  codeError,
  codeIn,
  connectLookup,
  refusedIn,
  systemLookup,
} from './guardedFetch.js';
import type { GuardRule, Lookup } from './guardedFetch.js';

/**
 * Streaming guarded HTTP client for the run door's session proxy (`adapters/net/proxyStream.ts`).
 *
 * Uses `undici.request` rather than `fetch` so:
 * - Upstream responses are NEVER auto-decompressed (preserving `Content-Encoding` and raw bytes).
 * - Request and response bodies stream directly without whole-body RAM buffering.
 * - Redirects (`301`/`302`/`303`/`307`/`308`) are never followed (`Agent` has no redirect
 *   interceptor), returning the raw response so the application layer enforces per-route policy.
 * - `304 Not Modified` passes through cleanly.
 *
 * Shares every SSRF and transport invariant with `guardedFetch.ts`: DNS pinning via
 * `connect.lookup`, `placeOf` public-only check (plus loopback only when `allowLoopback`),
 * HTTP/1.1 only (`allowH2: false`), and strict error sanitization.
 */

export type ProxyStreamOptions = {
  allowLoopback: boolean;
  lookup?: Lookup;
  connectionsPerOrigin?: number;
};

type AllowedHttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'OPTIONS';

function httpMethodOf(method: string): AllowedHttpMethod | null {
  switch (method.toUpperCase()) {
    case 'GET':
      return 'GET';
    case 'HEAD':
      return 'HEAD';
    case 'POST':
      return 'POST';
    case 'PUT':
      return 'PUT';
    case 'DELETE':
      return 'DELETE';
    case 'PATCH':
      return 'PATCH';
    case 'OPTIONS':
      return 'OPTIONS';
    default:
      return null;
  }
}

const TIMEOUT_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const TIMEOUT_MARKER = Symbol('proxy-stream-timeout');

/**
 * Converts an upstream failure into a `Refused`, the caller's own abort, or a sanitized
 * `TypeError('upstream failed')` holding at most an error code. Never exposes undici parser
 * errors, URLs, or upstream response bytes.
 */
function failureOf(
  error: unknown,
  callerSignal: AbortSignal | undefined,
  totalTimeout: AbortSignal,
): Error {
  const refused = refusedIn(error);
  if (refused !== undefined) return refused;
  const code = codeIn(error);
  if (code !== undefined && TIMEOUT_CODES.has(code)) return new Refused('timeout');
  if (totalTimeout.aborted) return new Refused('timeout');
  if (callerSignal?.aborted === true) {
    const reason: unknown = callerSignal.reason;
    return reason instanceof Error
      ? reason
      : new DOMException('The request was aborted.', 'AbortError');
  }
  return new TypeError(
    'upstream failed',
    code === undefined ? undefined : { cause: codeError(code) },
  );
}

/** Streams a Web `ReadableStream` directly to `undici.request`, cancelling on abort. */
async function* streamRequestBody(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onTooLarge: () => void,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  const onAbort = (): void => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  if (signal.aborted) {
    onAbort();
    reader.releaseLock();
    return;
  }
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for (;;) {
      let step: ReadableStreamReadResult<Uint8Array>;
      try {
        step = await reader.read();
      } catch (error) {
        if (error instanceof RangeError) onTooLarge();
        throw error;
      }
      if (step.done) break;
      if (step.value.byteLength > 0) yield step.value;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

type UpstreamBody = Dispatcher.ResponseData['body'];

/**
 * Wraps undici's `BodyReadable` into a demand-driven Web `ReadableStream<Uint8Array>` with
 * `highWaterMark: 0` (so SSE chunks flush immediately) and strict `maxBytes` enforcement.
 */
function streamResponseBody(
  upstream: UpstreamBody,
  maxBytes: number,
  fail: (error: unknown) => Error,
  onDone: () => void,
): ReadableStream<Uint8Array> {
  // Attach a no-op error listener so an asynchronous destroy after cancel never crashes the process.
  upstream.on('error', () => undefined);
  const iterator = upstream[Symbol.asyncIterator]();
  let read = 0;
  let finished = false;
  const done = (): void => {
    if (finished) return;
    finished = true;
    onDone();
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let step: IteratorResult<unknown>;
        try {
          step = await iterator.next();
        } catch (error) {
          done();
          controller.error(fail(error));
          return;
        }
        if (step.done === true) {
          done();
          controller.close();
          return;
        }
        const raw = step.value;
        const chunk =
          raw instanceof Uint8Array
            ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
            : typeof raw === 'string'
              ? new TextEncoder().encode(raw)
              : new Uint8Array(0);
        read += chunk.byteLength;
        if (read > maxBytes) {
          done();
          upstream.destroy();
          controller.error(new Refused('too_large'));
          return;
        }
        controller.enqueue(chunk);
      },
      async cancel() {
        done();
        upstream.destroy();
        await iterator.return?.().catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * Builds the streaming guarded upstream proxy client. Its two agents (https and http) live for
 * the process lifetime with a high per-origin pool so concurrent SSE streams and git clones never
 * starve each other.
 */
export function createProxyStream(options: ProxyStreamOptions): ProxyStream {
  const lookup = options.lookup ?? systemLookup;
  const connections = options.connectionsPerOrigin ?? LIMITS.proxyConnectionsPerOrigin;
  const overHttps: GuardRule = {
    allows: (place) => place === 'public' || (options.allowLoopback && place === 'loopback'),
    refusal: 'private_address',
  };
  const overHttp: GuardRule = { allows: (place) => place === 'loopback', refusal: 'not_https' };

  const httpsAgent = new Agent({
    allowH2: false,
    connections,
    connect: { lookup: connectLookup(lookup, overHttps) },
  });
  const httpAgent = new Agent({
    allowH2: false,
    connections,
    connect: { lookup: connectLookup(lookup, overHttp) },
  });

  const agentFor = (url: URL): Agent => {
    if (url.protocol === 'https:') {
      const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
      const family = isIP(host);
      if (family === 4 || family === 6) checkAddresses([{ address: host, family }], overHttps);
      return httpsAgent;
    }
    if (url.protocol === 'http:' && options.allowLoopback && LOOPBACK_NAMES.has(url.hostname)) {
      return httpAgent;
    }
    throw new Refused('not_https');
  };

  return async (req: ProxyStreamRequest): Promise<ProxyStreamResponse> => {
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      await req.body?.cancel().catch(() => undefined);
      throw new TypeError('upstream failed');
    }
    const method = httpMethodOf(req.method);
    if (method === null) {
      await req.body?.cancel().catch(() => undefined);
      throw new TypeError('upstream failed');
    }

    let dispatcher: Agent;
    try {
      dispatcher = agentFor(url);
    } catch (error) {
      await req.body?.cancel().catch(() => undefined);
      throw error;
    }

    const totalController = new AbortController();
    const timer = setTimeout(() => totalController.abort(TIMEOUT_MARKER), req.timeoutMs);
    timer.unref();
    const clearTimer = (): void => {
      clearTimeout(timer);
    };
    const signal =
      req.signal === undefined
        ? totalController.signal
        : AbortSignal.any([req.signal, totalController.signal]);
    const fail = (error: unknown): Error => failureOf(error, req.signal, totalController.signal);

    let requestBodyTooLarge = false;
    const outgoingBody =
      req.body === null
        ? null
        : streamRequestBody(req.body, signal, () => {
            requestBodyTooLarge = true;
          });

    let answer: Dispatcher.ResponseData;
    try {
      answer = await undiciRequest(url, {
        method,
        headers: req.headers,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- undici's runtime accepts AsyncIterable<Uint8Array> (lib/core/request.js isIterable), which its DispatchOptions .d.ts omits
        body: outgoingBody as Dispatcher.DispatchOptions['body'],
        headersTimeout: req.headersTimeoutMs,
        bodyTimeout: req.bodyTimeoutMs,
        signal,
        dispatcher,
      });
    } catch (error) {
      clearTimer();
      if (req.body !== null && !req.body.locked) {
        await req.body.cancel().catch(() => undefined);
      }
      if (requestBodyTooLarge) throw new RequestBodyTooLarge();
      throw fail(error);
    }

    // Prevent unhandled 'error' events when destroying an unread or aborted BodyReadable.
    answer.body.on('error', () => undefined);

    const headers: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(answer.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const each of value) headers.push([name, each]);
      } else {
        headers.push([name, value]);
      }
    }

    const hasNoBody = method === 'HEAD' || NO_BODY.has(answer.statusCode);
    if (hasNoBody) {
      await answer.body.dump().catch(() => undefined);
      clearTimer();
      return { kind: 'response', status: answer.statusCode, headers, body: null };
    }

    const rawLengthHeader = answer.headers['content-length'];
    const rawLength = Array.isArray(rawLengthHeader) ? rawLengthHeader[0] : rawLengthHeader;
    const declared = rawLength === undefined ? 0 : Number(rawLength);
    if (Number.isFinite(declared) && declared > req.maxResponseBytes) {
      answer.body.destroy();
      clearTimer();
      throw new Refused('too_large');
    }

    const body = streamResponseBody(answer.body, req.maxResponseBytes, fail, clearTimer);
    return { kind: 'response', status: answer.statusCode, headers, body };
  };
}
