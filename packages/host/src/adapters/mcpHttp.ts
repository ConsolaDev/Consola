/**
 * Consola's MCP server over MCP's Streamable HTTP (`POST /mcp`, as a stateless server), on a port
 * of the host's: the endpoint t3's adapters hand each provider session as t3's `t3-code` MCP
 * server (`runtime/consolaMcp.ts`), with a bearer token of its thread's own. The session host
 * serves it on its own port (an agent run's tools beside Consola's app tools); the machine host on
 * a loopback port of its own, which serves nothing else (`machine/bin.ts`).
 *
 * A port can be reachable by more than the CLI it was issued to (a sandbox's from outside, a
 * Mac's from any program or page on it), so nothing here works without a token, and nothing a
 * browser sends gets that far: a method other than `POST` is `405`; a request carrying an `Origin`
 * (a page's: the CLI sends none) or naming another `Host` than the endpoint was issued with
 * (`127.0.0.1:<port>`, so a name rebound to loopback is refused) is `403`; a missing or wrong
 * token `401`; a thread with `MCP_IN_FLIGHT_PER_THREAD` requests already in flight `429`; all
 * before the body is read. The token says which thread is calling (compared in constant time), and
 * is never logged or echoed. Each JSON-RPC message is answered as
 * `core/mcpProtocol.ts` reads it; a body of notifications alone is `202` with nothing in it, and no
 * stream is ever opened (`GET` is `405`, as MCP lets a server that offers none answer). No CORS.
 */
import * as ByteSize from 'effect/ByteSize';
import * as Effect from 'effect/Effect';
import * as HttpIncomingMessage from 'effect/http/HttpIncomingMessage';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import type { ThreadId } from '@consola/conversation';
import {
  callToolResult,
  initializeResult,
  listResourcesResult,
  listResourceTemplatesResult,
  listToolsResult,
  mcpError,
  pingResult,
  readMcpMessage,
  readResourceResult,
  unknownMethod,
} from '../core/mcpProtocol.ts';
import type { McpToolServer } from '../runtime/consolaMcp.ts';

export { MCP_PATH } from '../runtime/consolaMcp.ts';

/** The largest request body `/mcp` reads: a tool call's brief or artifact, with room to spare. */
const MCP_BODY_MAX = ByteSize.mebibytes(4);

/**
 * The most requests one thread's tokens may have in flight at once. A tool call can run git with
 * up to 32 MiB of output per stream (`runtime/checkoutChanges.ts`), so a client that fires calls
 * without waiting gets `429` past this rather than as many reads as it sends.
 */
export const MCP_IN_FLIGHT_PER_THREAD = 4;

/** Each server's requests in flight, per calling thread. */
const inFlightByServer = new WeakMap<McpToolServer, Map<ThreadId, number>>();

const inFlightOf = (server: McpToolServer): Map<ThreadId, number> => {
  const known = inFlightByServer.get(server);
  if (known !== undefined) return known;
  const fresh = new Map<ThreadId, number>();
  inFlightByServer.set(server, fresh);
  return fresh;
};

/** The token in an `Authorization: Bearer <token>` header, or `''`. */
const bearerToken = (request: HttpServerRequest.HttpServerRequest): string => {
  const header = request.headers.authorization ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? '';
};

/**
 * Whether a request comes the way the endpoint was issued: no `Origin` (only a page sends one),
 * and the `Host` the endpoint names, once the port is known.
 */
const fromTheIssuedEndpoint = (
  request: HttpServerRequest.HttpServerRequest,
  expectedHost: string | null,
): boolean =>
  request.headers.origin === undefined &&
  expectedHost !== null &&
  (request.headers.host ?? '').toLowerCase() === expectedHost;

const jsonAnswer = (body: unknown, status = 200) =>
  HttpServerResponse.text(JSON.stringify(body), {
    status,
    contentType: 'application/json',
  });

/** One JSON-RPC message's answer, or null for a notification or a reply. */
const answerOne = (
  server: McpToolServer,
  caller: ThreadId,
  message: unknown,
): Effect.Effect<unknown> => {
  const request = readMcpMessage(message);
  switch (request.kind) {
    case 'quiet':
      return Effect.succeed(null);
    case 'invalid':
      return Effect.succeed(mcpError(request.id, request.problem));
    case 'unknown-method':
      return Effect.succeed(unknownMethod(request.id, request.method));
    case 'initialize':
      return Effect.succeed(initializeResult(request.id, request.protocolVersion));
    case 'ping':
      return Effect.succeed(pingResult(request.id));
    case 'list-tools':
      return Effect.succeed(listToolsResult(request.id, server.tools));
    case 'list-resources':
      return Effect.succeed(listResourcesResult(request.id, server.resources));
    case 'list-resource-templates':
      return Effect.succeed(listResourceTemplatesResult(request.id));
    case 'read-resource':
      return Effect.succeed(
        readResourceResult(request.id, request.uri, server.readResource(request.uri)),
      );
    case 'call-tool':
      return server
        .callTool(caller, request.name, request.arguments)
        .pipe(Effect.map((answer) => callToolResult(request.id, answer)));
  }
};

const parseJson = (
  text: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

/** A request whose token was good: its body, read up to `MCP_BODY_MAX`, and its answers. */
const answerAuthorized = Effect.fn('answerAuthorized')(function* (
  server: McpToolServer,
  request: HttpServerRequest.HttpServerRequest,
  caller: ThreadId,
) {
  const body = yield* request.text.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, MCP_BODY_MAX),
    Effect.result,
  );
  if (body._tag === 'Failure') return HttpServerResponse.empty({ status: 413 });
  const parsed = parseJson(body.success);
  if (!parsed.ok) return jsonAnswer(mcpError(null, 'Parse error'), 400);
  const batch = Array.isArray(parsed.value);
  const messages: readonly unknown[] = batch ? (parsed.value as unknown[]) : [parsed.value];
  const answers = (yield* Effect.forEach(messages, (message) =>
    answerOne(server, caller, message),
  )).filter((answer) => answer !== null);
  if (answers.length === 0) return HttpServerResponse.empty({ status: 202 });
  return jsonAnswer(batch ? answers : answers[0]);
});

/**
 * Answers one request to `/mcp`: the method, where it comes from and the token first, then the
 * body. A failure of the host's own is logged (no token in it) and answered `500`.
 */
export const serveMcp = Effect.fn('serveMcp')(
  function* (server: McpToolServer) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.method !== 'POST') {
      return HttpServerResponse.empty({ status: 405, headers: { allow: 'POST' } });
    }
    if (!fromTheIssuedEndpoint(request, server.expectedHost())) {
      return HttpServerResponse.empty({ status: 403 });
    }
    const caller = server.threadForToken(bearerToken(request));
    if (caller === null) return HttpServerResponse.empty({ status: 401 });
    const inFlight = inFlightOf(server);
    const running = inFlight.get(caller) ?? 0;
    if (running >= MCP_IN_FLIGHT_PER_THREAD) {
      return HttpServerResponse.empty({ status: 429, headers: { 'retry-after': '1' } });
    }
    inFlight.set(caller, running + 1);
    return yield* answerAuthorized(server, request, caller).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          const left = (inFlight.get(caller) ?? 1) - 1;
          if (left <= 0) inFlight.delete(caller);
          else inFlight.set(caller, left);
        }),
      ),
    );
  },
  Effect.catchCause((cause) =>
    Effect.logError('A /mcp request failed; answered 500.', cause).pipe(
      Effect.as(HttpServerResponse.empty({ status: 500 })),
    ),
  ),
);
