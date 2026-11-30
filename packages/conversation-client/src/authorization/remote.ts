/**
 * Signing in to a host: a socket ticket for a bearer pass, then the socket URL that ticket opens.
 *
 * t3's (`client-runtime`'s `authorization/remote.ts` and the request half of `rpc/http.ts`), kept
 * to the one path a conversation takes, a bearer token at `POST /api/auth/websocket-ticket/rpc`:
 * DPoP, T3 Connect's relay, pairing and the analytics fields t3's client adds to a socket URL are
 * left behind. Requests go through Effect's `HttpClient`, which the app hands in (the page's
 * `fetch`, or Node's), so this file reaches no network itself. The pass travels only in the
 * request's `Authorization` header, never in a URL, a log or an error, and is handed in
 * `Redacted`; the header is among those the client's trace redacts, whatever the app's list says.
 */
import { msg } from '../i18n.ts';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Redacted from 'effect/Redacted';
import * as Schema from 'effect/Schema';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as Headers from 'effect/http/Headers';

import { MarkedText, markedTextEnglish } from '../errors/translatable.ts';
import {
  AuthWebSocketTicketResult,
  EnvironmentAuthInvalidBody,
  HostEnvironmentDescriptor,
} from '../rpc/hostWire.ts';
import type { AuthWebSocketTicketUse } from '../rpc/hostWire.ts';

const DEFAULT_REMOTE_REQUEST_TIMEOUT_MS = 10_000;

export class RemoteEnvironmentAuthFetchError extends Schema.TaggedError<RemoteEnvironmentAuthFetchError>()(
  'RemoteEnvironmentAuthFetchError',
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.Defect(),
  },
) {}

export class RemoteEnvironmentAuthInvalidJsonError extends Schema.TaggedError<RemoteEnvironmentAuthInvalidJsonError>()(
  'RemoteEnvironmentAuthInvalidJsonError',
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.Defect(),
  },
) {}

export class RemoteEnvironmentAuthUndeclaredStatusError extends Schema.TaggedError<RemoteEnvironmentAuthUndeclaredStatusError>()(
  'RemoteEnvironmentAuthUndeclaredStatusError',
  {
    status: Schema.Number,
    requestUrl: Schema.String,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg('Remote environment endpoint {url} returned undeclared status {status}.', {
        url: this.requestUrl,
        status: String(this.status),
      }),
    ];
  }
}

export class RemoteEnvironmentAuthTimeoutError extends Schema.TaggedError<RemoteEnvironmentAuthTimeoutError>()(
  'RemoteEnvironmentAuthTimeoutError',
  {
    requestUrl: Schema.String,
    timeoutMs: Schema.Number,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg('Remote environment endpoint {url} timed out after {timeoutMs}ms.', {
        url: this.requestUrl,
        timeoutMs: String(this.timeoutMs),
      }),
    ];
  }
}

/**
 * The host refused the pass a ticket was asked with: t3's `EnvironmentAuthInvalidError` answer
 * (`401`), with its reason. It carries no pass.
 */
export class EnvironmentAuthInvalidError extends Schema.TaggedError<EnvironmentAuthInvalidError>()(
  'EnvironmentAuthInvalidError',
  {
    reason: Schema.Literals(['missing_credential', 'invalid_credential']),
  },
) {
  override get message(): string {
    return `The environment rejected this client's credentials (${this.reason}).`;
  }
}

export type RemoteEnvironmentRequestError =
  | EnvironmentAuthInvalidError
  | RemoteEnvironmentAuthFetchError
  | RemoteEnvironmentAuthInvalidJsonError
  | RemoteEnvironmentAuthUndeclaredStatusError
  | RemoteEnvironmentAuthTimeoutError;
export type RemoteEnvironmentAuthError = RemoteEnvironmentRequestError;

/** `path` on the host at `httpBaseUrl`, its own path and query dropped. */
export const environmentEndpointUrl = (httpBaseUrl: string, path: string): string => {
  const url = new URL(httpBaseUrl);
  url.pathname = path;
  url.search = '';
  url.hash = '';
  return url.toString();
};

const decodeTicket = HttpClientResponse.schemaBodyJson(AuthWebSocketTicketResult);
const decodeRefusal = HttpClientResponse.schemaBodyJson(EnvironmentAuthInvalidBody);
const decodeDescriptor = HttpClientResponse.schemaBodyJson(HostEnvironmentDescriptor);

/**
 * `request` against `requestUrl`, bounded by `timeoutMs`, its failures named as t3 names them: a
 * request that never got an answer, one that took too long, an answer that is not the JSON
 * declared, a status the route does not declare.
 */
const executeEnvironmentHttpRequest = <A>(
  requestUrl: string,
  timeoutMs: number,
  request: HttpClientRequest.HttpClientRequest,
  read: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Effect.Effect<A, RemoteEnvironmentRequestError>,
): Effect.Effect<A, RemoteEnvironmentRequestError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request).pipe(
      Effect.mapError(
        (cause) =>
          new RemoteEnvironmentAuthFetchError({
            message: markedTextEnglish([
              msg('Could not reach the remote environment at {url}.', { url: requestUrl }),
            ]),
            i18nMessage: [
              msg('Could not reach the remote environment at {url}.', { url: requestUrl }),
            ],
            // What went wrong beneath the client, never the client's error itself: that holds the
            // request, and a ticket request's headers hold the pass.
            cause: 'cause' in cause.reason ? cause.reason.cause : cause.reason._tag,
          }),
      ),
    );
    return yield* read(response);
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new RemoteEnvironmentAuthTimeoutError({ requestUrl, timeoutMs })),
        onSome: Effect.succeed,
      }),
    ),
  );

const invalidJson = (requestUrl: string) => (cause: unknown) =>
  new RemoteEnvironmentAuthInvalidJsonError({
    message: markedTextEnglish([
      msg('The remote environment at {url} answered with an unreadable body.', { url: requestUrl }),
    ]),
    i18nMessage: [
      msg('The remote environment at {url} answered with an unreadable body.', { url: requestUrl }),
    ],
    cause,
  });

/** What a host says about itself, at `GET /.well-known/consola/environment`, asked with no pass. */
export const fetchRemoteEnvironmentDescriptor = Effect.fn(
  'conversationClient.authorization.fetchRemoteEnvironmentDescriptor',
)(function* (input: { readonly httpBaseUrl: string; readonly timeoutMs?: number }) {
  const requestUrl = environmentEndpointUrl(input.httpBaseUrl, '/.well-known/consola/environment');
  return yield* executeEnvironmentHttpRequest(
    requestUrl,
    input.timeoutMs ?? DEFAULT_REMOTE_REQUEST_TIMEOUT_MS,
    HttpClientRequest.get(requestUrl),
    (response) =>
      response.status === 200
        ? decodeDescriptor(response).pipe(Effect.mapError(invalidJson(requestUrl)))
        : Effect.fail(
            new RemoteEnvironmentAuthUndeclaredStatusError({ status: response.status, requestUrl }),
          ),
  );
});

/**
 * A socket ticket for `bearerToken`, as t3's client asks for one (`issueRemoteWebSocketTicket`):
 * `POST /api/auth/websocket-ticket/<use>` with `Authorization: Bearer <token>`. A `401` is the
 * host refusing the pass.
 */
export const issueRemoteWebSocketTicket = Effect.fn(
  'conversationClient.authorization.issueRemoteWebSocketTicket',
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly bearerToken: Redacted.Redacted<string>;
  readonly use?: AuthWebSocketTicketUse;
  readonly timeoutMs?: number;
}) {
  const requestUrl = environmentEndpointUrl(
    input.httpBaseUrl,
    `/api/auth/websocket-ticket/${input.use ?? 'rpc'}`,
  );
  // The app's HTTP client traces each request with its headers, but those named here: the pass
  // is one, whatever the app's own list says.
  const redactedHeaders = yield* Headers.CurrentRedactedNames;
  return yield* executeEnvironmentHttpRequest(
    requestUrl,
    input.timeoutMs ?? DEFAULT_REMOTE_REQUEST_TIMEOUT_MS,
    HttpClientRequest.post(requestUrl).pipe(HttpClientRequest.bearerToken(input.bearerToken)),
    (response) => {
      if (response.status === 200) {
        return decodeTicket(response).pipe(Effect.mapError(invalidJson(requestUrl)));
      }
      if (response.status === 401) {
        return decodeRefusal(response).pipe(
          Effect.mapError(invalidJson(requestUrl)),
          Effect.flatMap((refusal) =>
            Effect.fail(new EnvironmentAuthInvalidError({ reason: refusal.reason })),
          ),
        );
      }
      return Effect.fail(
        new RemoteEnvironmentAuthUndeclaredStatusError({ status: response.status, requestUrl }),
      );
    },
  ).pipe(
    Effect.provideService(
      Headers.CurrentRedactedNames,
      redactedHeaders.includes('authorization')
        ? redactedHeaders
        : [...redactedHeaders, 'authorization'],
    ),
  );
});

/** The host's RPC socket URL, `/ws` beside its HTTP origin, over `ws:` or `wss:`. */
export function rpcSocketUrl(httpBaseUrl: string): URL {
  const url = new URL(httpBaseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws';
  url.search = '';
  url.hash = '';
  return url;
}

/**
 * The socket URL a fresh ticket for `bearerToken` opens: `/ws` with the ticket in `wsTicket`, the
 * one place t3's host reads it. A ticket is good for one socket, once, for seconds, so the URL
 * opens nothing once used or a moment old.
 */
export const resolveRemoteWebSocketConnectionUrl = Effect.fn(
  'conversationClient.authorization.resolveRemoteWebSocketConnectionUrl',
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly bearerToken: Redacted.Redacted<string>;
  readonly timeoutMs?: number;
}) {
  const issued = yield* issueRemoteWebSocketTicket({
    httpBaseUrl: input.httpBaseUrl,
    bearerToken: input.bearerToken,
    use: 'rpc',
    ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
  });
  const url = rpcSocketUrl(input.httpBaseUrl);
  url.searchParams.set('wsTicket', Redacted.value(issued.ticket));
  return url.toString();
});
