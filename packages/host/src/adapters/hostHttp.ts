/**
 * The HTTP calls a client makes before it opens a bearer environment's socket, as t3's client
 * made them (its `connection/resolver.ts` → `authorization/service.ts` `authorizeBearer`),
 * answered for one session with the credential its program verifies as the bearer token (the
 * session host's pass, `HostAccess`). Each follows t3's handler and answers with t3's own schemas.
 * `@consola/conversation-client` reads the descriptor and asks for a ticket (its
 * `authorization/remote.ts`):
 *
 * - `GET /.well-known/consola/environment`: the environment's descriptor, unauthenticated as in
 *   t3 (`http.ts` `layerServerEnvironmentHttpApi`, `"descriptor"`, at t3's
 *   `/.well-known/t3/environment`, which the host answered too until t3's client left the
 *   repository, 42.55).
 * - `POST /api/auth/websocket-ticket/rpc` with `Authorization: Bearer <credential>`: a ticket for
 *   the socket (`auth/http.ts` `"webSocketTicketFor"`, `EnvironmentAuth.issueWebSocketTicket`),
 *   which the program issues (the session host's: never the pass, but random, in memory, good for
 *   one socket once and for a few seconds), so the credential travels in a header alone and never
 *   in a socket's URL.
 *
 * The ticket call checks the credential first, as t3's `EnvironmentAuthenticatedAuth` runs before
 * its handler. A refused credential is t3's `EnvironmentAuthInvalidError` (`401`), which a client
 * reads as "the credential is invalid" (`@consola/conversation-client` then asks its app for a new
 * pass).
 *
 * Every other path is a `404`, the three t3's client also read once connected included (its
 * session, `/api/auth/session`, and two orchestration reads, `/api/orchestration/shell` and
 * `/api/orchestration/threads/:threadId/bounded`), which no client has asked for since t3's client
 * left (42.55).
 */
import {
  AuthWebSocketTicketResult,
  EnvironmentAuthInvalidError,
  ExecutionEnvironmentDescriptor,
} from '@consola/orchestration/serverWire.ts';
import * as Cause from 'effect/Cause';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import * as HttpMiddleware from 'effect/http/HttpMiddleware';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import {
  browserApiCorsAllowedHeaders,
  browserApiCorsAllowedMethods,
} from '@consola/orchestration/httpCors.ts';

/** Where a client reads the environment's descriptor (`@consola/conversation-client`'s). */
export const DESCRIPTOR_PATH = '/.well-known/consola/environment';
export const RPC_TICKET_PATH = '/api/auth/websocket-ticket/rpc';

/** t3's errors carry a trace id; the host traces nothing, so it says so. */
const TRACE_ID = 'untraced';

/** What a verified credential lets in: a client of the session, until it expires. */
export type Admission = {
  /** When the credential expires, in epoch seconds. */
  readonly expiresAtSeconds: number;
};

/** A credential refused: `missing` when there was none, else it is invalid (whatever the reason). */
export type CredentialRefused = { readonly missing: boolean };

/** A ticket for one socket, and when it stops opening one, in epoch milliseconds. */
export type SocketTicket = { readonly ticket: string; readonly expiresAtMs: number };

export interface HostHttp {
  readonly environment: ExecutionEnvironmentDescriptor;
  /** Verifies a bearer credential for this session, now. */
  readonly verify: (credential: string) => Effect.Effect<Admission, CredentialRefused>;
  /** A socket ticket for a credential just verified. */
  readonly issueTicket: (admission: Admission) => Effect.Effect<SocketTicket>;
}

/** The credential in an `Authorization: Bearer <credential>` header, or `''`. */
const bearerCredential = (request: HttpServerRequest.HttpServerRequest): string => {
  const header = request.headers.authorization ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? '';
};

/**
 * A refused credential, as t3's `EnvironmentAuthenticatedAuth` refuses a bearer token: `401`
 * `EnvironmentAuthInvalidError`, the only refusal the ticket call declares. A pass naming another
 * session is an invalid credential here too (t3 has no other answer).
 */
const respondRefused = (rejected: CredentialRefused) =>
  HttpServerResponse.schemaJson(EnvironmentAuthInvalidError)(
    new EnvironmentAuthInvalidError({
      code: 'auth_invalid',
      reason: rejected.missing ? 'missing_credential' : 'invalid_credential',
      traceId: TRACE_ID,
    }),
    { status: 401 },
  );

const descriptor = (http: HostHttp) =>
  HttpServerResponse.schemaJson(ExecutionEnvironmentDescriptor)(http.environment);

const webSocketTicket = (http: HostHttp, credential: string) =>
  http.verify(credential).pipe(
    Effect.matchEffect({
      onFailure: respondRefused,
      onSuccess: (admission) =>
        http.issueTicket(admission).pipe(
          Effect.flatMap((issued) =>
            HttpServerResponse.schemaJson(AuthWebSocketTicketResult)({
              ticket: Redacted.make(issued.ticket),
              expiresAt: DateTime.makeUnsafe(issued.expiresAtMs),
            }),
          ),
        ),
    }),
  );

/**
 * t3's browser API CORS (`http.ts` `layerBrowserApiCors`, with t3's lists from the lifted
 * `httpCors.ts`), as a packaged t3 server sends it: any origin, no cookies, so a page on another
 * origin can make these calls with the credential in a header.
 */
const cors = HttpMiddleware.cors({
  allowedMethods: browserApiCorsAllowedMethods,
  allowedHeaders: browserApiCorsAllowedHeaders,
  maxAge: 600,
});

/**
 * Answers every request but the socket's: one of these calls, or a `404` for any other method or
 * path, before a credential is looked at. Each answer carries t3's CORS headers, so a page on another
 * origin can read it, a `404` included, and a preflight is answered.
 */
export const serveHostHttp = (http: HostHttp, url: URL) =>
  cors(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const path = url.pathname;
      if (path === DESCRIPTOR_PATH && request.method === 'GET') {
        return yield* descriptor(http);
      }
      if (path === RPC_TICKET_PATH && request.method === 'POST') {
        return yield* webSocketTicket(http, bearerCredential(request));
      }
      return HttpServerResponse.empty({ status: 404 });
    }),
  ).pipe(
    // A failure here is the host's own (a refused credential is an answer, above). It is logged,
    // with the request's credential taken out, and answered `500`.
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const credential = bearerCredential(request);
        const detail = Cause.pretty(cause);
        yield* Effect.logError(
          `Host HTTP ${request.method} ${url.pathname} failed; answered 500.`,
          credential === '' ? detail : detail.replaceAll(credential, '[pass]'),
        );
        return HttpServerResponse.empty({ status: 500 });
      }),
    ),
  );
