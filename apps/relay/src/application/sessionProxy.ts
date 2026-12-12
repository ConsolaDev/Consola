import { RUN_TOKEN_PATTERN } from '../domain/calls.js';
import { LIMITS } from '../domain/limits.js';
import { Refused } from '../domain/refused.js';
import {
  RequestBodyTooLarge,
  extractSessionToken,
  gitBasicAuthHeader,
  parseSessionProxyRoute,
  rewriteGitHubRedirectLocation,
  routeMaxResponseBytes,
  sanitizeRequestHeaders,
  sanitizeResponseHeaders,
} from '../domain/sessionProxy.js';
import type { MatchedSessionProxyRoute, SessionUpstreams } from '../domain/sessionProxy.js';
import { redactedText } from '../domain/words.js';
import type {
  Holder,
  Log,
  ProxyStream,
  ProxyStreamResponse,
  SessionReach,
  SessionResolvePort,
  SessionResolveTarget,
  TokenCheck,
} from './ports.js';
import { sessionReachSecrets } from './sessionResolveCache.js';

/**
 * Use case for the run door's session credential proxy (`application/sessionProxy.ts`):
 *
 * - Validates raw paths, methods, and query strings strictly before auth or upstream routing.
 * - Verifies the relay run token cryptographically (`tokenCheck`) BEFORE reading any body or
 *   contacting cloud-api.
 * - Resolves `(token, 'model' | 'git')` through `SessionResolvePort` (backed by the cache).
 * - Enforces harness isolation on `/model/{claude,codex}/v1/*` and repository isolation on
 *   `/git/{owner}/{repo}...` and `/api/v3/repos/{owner}/{repo}...`.
 * - Injects upstream credentials ONLY toward the pinned upstream origin, strips client tokens
 *   and hop-by-hop/edge headers, streams request/response bodies without buffering, enforces
 *   strict redirect policy, and redacts raw upstream secrets from small error responses.
 * - Implements `Holder` so secrets remain scrubbed for the entire lifetime of every active
 *   streaming request, even if the resolve cache evicts its entry mid-stream.
 */

export type SessionProxyOptions = {
  resolve: SessionResolvePort;
  proxyStream: ProxyStream;
  tokenCheck: TokenCheck;
  upstreams: SessionUpstreams;
  log: Log;
  timeouts?: {
    headersTimeoutMs?: number;
    bodyTimeoutMs?: number;
    timeoutMs?: number;
  };
};

export type SessionProxy = Holder & {
  handle(request: Request): Promise<Response>;
};

const plain = (status: number, text: string, more: Record<string, string> = {}): Response =>
  new Response(text, {
    status,
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', ...more },
  });

/**
 * Bare 401 on model and GitHub API routes; `WWW-Authenticate: Basic` on `/git/*` alone so git's
 * HTTP transport recognizes the auth challenge.
 */
function unauthorizedFor(route: MatchedSessionProxyRoute): Response {
  if (route.kind === 'git') {
    return new Response(null, {
      status: 401,
      headers: { 'cache-control': 'no-store', 'www-authenticate': 'Basic realm="consola-relay"' },
    });
  }
  return new Response(null, { status: 401, headers: { 'cache-control': 'no-store' } });
}

const isTextOrJsonContentType = (contentType: string | null): boolean => {
  if (contentType === null) return false;
  const media = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    media.startsWith('text/') ||
    media === 'application/json' ||
    media.endsWith('+json') ||
    media === 'application/xml' ||
    media.endsWith('+xml')
  );
};

const headerLookup = (
  headers: ReadonlyArray<readonly [string, string]>,
  targetName: string,
): string | null => {
  const lower = targetName.toLowerCase();
  for (const [name, value] of headers) {
    if (name.toLowerCase() === lower) return value;
  }
  return null;
};

/** Wraps `body` so `onDone` runs exactly once when the stream closes, errors, or is cancelled. */
function releaseOnEnd(
  body: ReadableStream<Uint8Array>,
  onDone: () => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  const done = (): void => {
    if (finished) return;
    finished = true;
    onDone();
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let step: ReadableStreamReadResult<Uint8Array>;
        try {
          step = await reader.read();
        } catch (error) {
          done();
          controller.error(error);
          return;
        }
        if (step.done) {
          done();
          controller.close();
          return;
        }
        controller.enqueue(step.value);
      },
      async cancel(reason) {
        done();
        await reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * Redacts upstream secrets from small uncompressed JSON/text error bodies (`status >= 400`).
 * If the error body grows past `LIMITS.errorRedactBytes`, switches seamlessly to streaming without
 * buffering the remainder into RAM.
 */
async function redactSmallErrorResponse(
  route: MatchedSessionProxyRoute,
  upstream: ProxyStreamResponse,
  headers: Headers,
  redactValues: readonly string[],
  release: () => void,
): Promise<Response> {
  const body = upstream.body;
  if (body === null) {
    release();
    return new Response(null, { status: upstream.status, headers });
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let overflowed = false;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      chunks.push(step.value);
      total += step.value.byteLength;
      if (total > LIMITS.errorRedactBytes) {
        overflowed = true;
        break;
      }
    }
  } catch {
    release();
    return plain(502, 'The upstream connection failed while reading an error response.');
  }

  if (overflowed) {
    let index = 0;
    let finished = false;
    const done = (): void => {
      if (finished) return;
      finished = true;
      release();
    };
    const resumed = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          if (index < chunks.length) {
            const next = chunks[index];
            index += 1;
            if (next !== undefined) controller.enqueue(next);
            return;
          }
          let step: ReadableStreamReadResult<Uint8Array>;
          try {
            step = await reader.read();
          } catch (error) {
            done();
            controller.error(error);
            return;
          }
          if (step.done) {
            done();
            controller.close();
            return;
          }
          controller.enqueue(step.value);
        },
        async cancel(reason) {
          done();
          await reader.cancel(reason).catch(() => undefined);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(resumed, { status: upstream.status, headers });
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(combined);
  const scrubbed = redactedText(text, redactValues);
  const encoded = new TextEncoder().encode(scrubbed);
  if (route.kind !== 'git') {
    headers.set('content-length', String(encoded.byteLength));
  }
  release();
  return new Response(encoded, { status: upstream.status, headers });
}

type UpstreamPlan = {
  url: string;
  authHeaderName: 'authorization' | 'x-api-key';
  authHeaderValue: string;
  redactValues: string[];
};

function buildUpstreamPlan(
  route: MatchedSessionProxyRoute,
  reach: SessionReach,
  upstreams: SessionUpstreams,
  relayToken: string,
): UpstreamPlan | 'forbidden' | 'mismatch' {
  if (route.kind === 'model') {
    if (reach.target !== 'model') return 'mismatch';
    if (reach.harness !== route.harness) return 'forbidden';
    if (route.harness === 'claude') {
      return {
        url: `${upstreams.anthropic}${route.upstreamPath}${route.search}`,
        authHeaderName: 'x-api-key',
        authHeaderValue: reach.apiKey,
        redactValues: [relayToken, reach.apiKey],
      };
    }
    const bearer = `Bearer ${reach.apiKey}`;
    return {
      url: `${upstreams.openai}${route.upstreamPath}${route.search}`,
      authHeaderName: 'authorization',
      authHeaderValue: bearer,
      redactValues: [relayToken, bearer, reach.apiKey],
    };
  }

  if (reach.target !== 'git') return 'mismatch';

  if (route.kind === 'git') {
    if (route.repository.toLowerCase() !== reach.repository.toLowerCase()) return 'forbidden';
    const basic = gitBasicAuthHeader(reach.token);
    return {
      url: `${upstreams.githubGit}/${reach.repository}.git/${route.endpoint}${route.query}`,
      authHeaderName: 'authorization',
      authHeaderValue: basic,
      redactValues: [relayToken, basic, `Bearer ${reach.token}`, reach.token],
    };
  }

  if (route.kind === 'github-rest') {
    if (
      route.scopedRepo !== null &&
      route.scopedRepo.toLowerCase() !== reach.repository.toLowerCase()
    ) {
      return 'forbidden';
    }
    const bearer = `Bearer ${reach.token}`;
    return {
      url: `${upstreams.githubApi}${route.upstreamPath}${route.search}`,
      authHeaderName: 'authorization',
      authHeaderValue: bearer,
      redactValues: [relayToken, bearer, reach.token],
    };
  }

  const bearer = `Bearer ${reach.token}`;
  return {
    url: `${upstreams.githubApi}${route.upstreamPath}${route.search}`,
    authHeaderName: 'authorization',
    authHeaderValue: bearer,
    redactValues: [relayToken, bearer, reach.token],
  };
}

export function createSessionProxy(options: SessionProxyOptions): SessionProxy {
  const { resolve, proxyStream, tokenCheck, upstreams, log } = options;
  const headersTimeoutMs =
    options.timeouts?.headersTimeoutMs ?? LIMITS.sessionProxyHeadersTimeoutMs;
  const bodyTimeoutMs = options.timeouts?.bodyTimeoutMs ?? LIMITS.sessionProxyBodyTimeoutMs;
  const timeoutMs = options.timeouts?.timeoutMs ?? LIMITS.sessionProxyTimeoutMs;

  const activeSecrets = new Map<number, string[]>();
  let nextRequestId = 0;

  return {
    async handle(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const route = parseSessionProxyRoute(request.method, url.pathname, url.search);
      if (route.kind === 'invalid') return plain(400, 'Bad request.');
      if (route.kind === 'not_found') return plain(404, 'Not found.');
      if (route.kind === 'method_not_allowed') {
        return new Response(null, {
          status: 405,
          headers: { allow: route.allow, 'cache-control': 'no-store' },
        });
      }

      // Cryptographically verify the relay run token BEFORE reading any body or asking the API.
      const token = extractSessionToken(route, request.headers);
      if (token === null || !RUN_TOKEN_PATTERN.test(token) || !tokenCheck(token)) {
        return unauthorizedFor(route);
      }

      nextRequestId += 1;
      const activeId = nextRequestId;
      activeSecrets.set(activeId, [token]);
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        activeSecrets.delete(activeId);
      };

      let handedOffToStream = false;
      try {
        const target: SessionResolveTarget = route.kind === 'model' ? 'model' : 'git';
        const resolved = await resolve.resolveSession(token, target);
        if (resolved.kind === 'ended' || resolved.kind === 'unknown') {
          return unauthorizedFor(route);
        }
        if (resolved.kind === 'unavailable') {
          return plain(
            503,
            'The relay could not verify this session with Consola. Try again shortly.',
          );
        }

        // Hold every secret form of the resolved credential while this request runs.
        activeSecrets.set(activeId, [token, ...sessionReachSecrets(resolved.answer)]);

        const plan = buildUpstreamPlan(route, resolved.answer, upstreams, token);
        if (plan === 'forbidden') {
          log.warn('refused a session proxy request: isolation check failed', {
            kind: route.kind,
            sessionId: resolved.answer.sessionId,
            workspaceId: resolved.answer.workspaceId,
          });
          return plain(403, 'Forbidden.');
        }
        if (plan === 'mismatch') {
          log.error('the API answered a session resolve for the wrong target', {
            kind: route.kind,
            target,
          });
          return plain(502, 'Bad gateway.');
        }

        const outgoingHeaders = sanitizeRequestHeaders(route, request.headers, request.method);
        outgoingHeaders[plan.authHeaderName] = plan.authHeaderValue;

        const hasBody =
          request.body !== null &&
          request.method !== 'GET' &&
          request.method !== 'HEAD' &&
          !(
            request.headers.get('content-length')?.trim() === '0' &&
            request.headers.get('transfer-encoding') === null
          );
        if (!hasBody && request.body !== null) {
          await request.body.cancel().catch(() => undefined);
        }

        let upstream: ProxyStreamResponse;
        try {
          upstream = await proxyStream({
            url: plan.url,
            method: request.method,
            headers: outgoingHeaders,
            body: hasBody ? request.body : null,
            maxResponseBytes: routeMaxResponseBytes(route),
            headersTimeoutMs,
            bodyTimeoutMs,
            timeoutMs,
            signal: request.signal,
          });
        } catch (error) {
          if (error instanceof RequestBodyTooLarge) {
            return plain(413, 'The request body is larger than the relay reads.');
          }
          if (error instanceof Refused) {
            log.warn('refused an upstream session proxy request', {
              kind: route.kind,
              reason: error.reason,
              sessionId: resolved.answer.sessionId,
            });
            return plain(
              error.reason === 'timeout' ? 504 : 502,
              error.reason === 'timeout' ? 'Gateway timeout.' : 'Bad gateway.',
            );
          }
          if (request.signal.aborted) {
            log.warn('session proxy client disconnected', {
              kind: route.kind,
              sessionId: resolved.answer.sessionId,
            });
            return plain(502, 'Bad gateway.');
          }
          log.warn('the session proxy could not reach upstream', {
            kind: route.kind,
            sessionId: resolved.answer.sessionId,
            err: error,
          });
          return plain(502, 'Bad gateway.');
        }

        // Handle 3xx redirects (304 Not Modified passes through cleanly, never a redirect).
        let rewrittenLocation: string | null = null;
        if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
          if (route.kind !== 'github-rest') {
            await upstream.body?.cancel().catch(() => undefined);
            log.warn('refused an upstream redirect on session proxy', {
              kind: route.kind,
              status: upstream.status,
              sessionId: resolved.answer.sessionId,
            });
            return plain(502, 'Bad gateway.');
          }
          const rawLocation = headerLookup(upstream.headers, 'location');
          rewrittenLocation = rewriteGitHubRedirectLocation(
            upstream.status,
            rawLocation,
            plan.url,
            upstreams.githubApi,
          );
          if (rewrittenLocation === null) {
            await upstream.body?.cancel().catch(() => undefined);
            log.warn('refused an upstream redirect on github rest proxy', {
              status: upstream.status,
              sessionId: resolved.answer.sessionId,
            });
            return plain(502, 'Bad gateway.');
          }
        }

        const responseHeaders = sanitizeResponseHeaders(route, upstream.headers);
        if (rewrittenLocation !== null) {
          responseHeaders.set('location', rewrittenLocation);
        }

        // Redact raw upstream secrets from small uncompressed JSON/text error bodies.
        const contentEncoding = headerLookup(upstream.headers, 'content-encoding')
          ?.trim()
          .toLowerCase();
        const uncompressed = contentEncoding === undefined || contentEncoding === 'identity';
        if (
          upstream.status >= 400 &&
          upstream.body !== null &&
          uncompressed &&
          isTextOrJsonContentType(headerLookup(upstream.headers, 'content-type'))
        ) {
          handedOffToStream = true;
          return await redactSmallErrorResponse(
            route,
            upstream,
            responseHeaders,
            plan.redactValues,
            release,
          );
        }

        if (upstream.body === null) {
          return new Response(null, { status: upstream.status, headers: responseHeaders });
        }

        handedOffToStream = true;
        return new Response(releaseOnEnd(upstream.body, release), {
          status: upstream.status,
          headers: responseHeaders,
        });
      } finally {
        if (!handedOffToStream) release();
      }
    },

    held: () => [...activeSecrets.values()].flat(),
  };
}
