/**
 * The machine host's server: the core's `listenHost` on a Unix socket in Consola's state folder,
 * which only the person's own user may open (`0600`, in a `0700` folder: `adapters/socketPath.ts`),
 * so desktop main, its one client, needs no port and no credential. Its access (`HostAccess`):
 *
 * - its own routes (`MACHINE_SESSIONS_PATH`): `GET` lists the open sessions, `POST` opens one on
 *   the harness record it names (refused `409` with the folder-trust rule's question where it
 *   waits for the person's answer for the folder), `DELETE …/<id>` closes one, and
 *   `GET …/<id>/app-documents/<attachment id>` answers an MCP app's document the orchestration
 *   saved for that open session's thread (42.43, CON-211), as `mcpAppDocumentResponse` answers it
 *   (the frame's bootstraps, its sandbox and the policy the tool declared), and only one a tool
 *   row of that thread names: the sessions share one attachments folder; and
 *   `GET MACHINE_WORKTREES_PATH`, every thread's worktree and the folders claimed for one not yet
 *   bound (`runtime/worktrees.ts`), for a host started with a worktrees folder (a `404` otherwise);
 * - `GET /ws?session=<id>` opens a socket served that open session, with no credential's end
 *   (`until: null`) but the session's (`sessionEnd`): it is closed with `4401` once the session
 *   closes (main's `DELETE`, or its thread's event stream ending), and the session's thread
 *   refuses every command from then on; a socket naming no open session is refused (`4401`);
 * - none of t3's calls before the socket (no descriptor, ticket or session reads): main relays
 *   sockets alone, so each is the `404` of an unknown path;
 * - every frame a client sends is held to `SOCKET_FRAME_MAX_BYTES`, the cap main's relay keeps.
 */
import { mcpAppDocumentResponse } from '@consola/conversation/mcpApp';
import { SOCKET_FRAME_MAX_BYTES } from '@consola/conversation/socketFrameParts';
import type { FolderQuestion, MachineRefusal } from '@consola/runner-protocol';
import * as ByteSize from 'effect/ByteSize';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import type * as Scope from 'effect/Scope';
import * as HttpIncomingMessage from 'effect/http/HttpIncomingMessage';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import { hostEnvironment, listenHost } from '../../adapters/rpcServer.ts';
import type {
  HostAccess,
  HostListenError,
  HostListening,
  ServedSession,
} from '../../adapters/rpcServer.ts';
import { savedDocumentText } from '../core/appDocuments.ts';
import {
  appDocumentOfPath,
  MACHINE_REQUEST_MAX_BYTES,
  MACHINE_SESSIONS_PATH,
  MACHINE_WORKTREES_PATH,
  readOpenRequest,
  SESSION_QUERY_PARAM,
  sessionIdOfPath,
} from '../core/requests.ts';
import type { AppDocumentPath, OpenSessionView } from '../core/requests.ts';
import { isThreadDocumentId, threadAppOf } from '../runtime/appDocuments.ts';
import type { MachineSession, MachineSessions } from '../runtime/machineSessions.ts';
import type { ThreadHandle } from '../../runtime/threadRuntime.ts';

export interface MachineServerOptions {
  /** The socket's path, in Consola's state folder. */
  readonly socketPath: string;
  readonly sessions: MachineSessions;
}

/** t3's auth descriptor for a host only its owner's user can reach: no credential at all. */
const MACHINE_HOST_AUTH: HostAccess['auth'] = {
  policy: 'desktop-managed-local',
  bootstrapMethods: [],
  sessionMethods: [],
  sessionCookieName: 't3_session',
};

const view = (session: MachineSession): OpenSessionView => ({
  sessionId: session.sessionId,
  harnessId: session.harnessId,
  instanceId: session.instanceId,
  cwd: session.cwd,
});

const served = (session: MachineSession): ServedSession => ({
  sessionId: session.sessionId,
  // On the Mac the host names the machine: nothing reaches it but the person's own user.
  environment: hostEnvironment({
    sessionId: session.sessionId,
    namesMachine: true,
    sideChats: session.handle.sideChats !== null,
    subagentThreads: session.handle.subagents !== null,
    worktrees: session.handle.worktrees !== null,
  }),
  runtime: session.handle,
});

/** Why a socket of a session that closed is closed (`4401`). */
export const sessionClosedReason = (sessionId: string): string =>
  `Session ${sessionId} was closed.`;

/** A refusal's body: `@consola/runner-protocol`'s `MachineRefusal`. */
const refused = (status: number, reason: string, question?: FolderQuestion) =>
  HttpServerResponse.jsonUnsafe(
    { error: reason, ...(question === undefined ? {} : { question }) } satisfies MachineRefusal,
    { status },
  );

/**
 * A request body, as JSON, read up to the machine host's cap: the cap holds while it is read
 * (`MaxBodySize`, which stops a chunked body as it passes the cap), whatever it says its length is.
 */
const jsonBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const text = yield* request.text.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(MACHINE_REQUEST_MAX_BYTES),
    ),
    Effect.result,
  );
  if (text._tag === 'Failure') return { tooLarge: true } as const;
  // Not JSON reads as no body, which the reader refuses.
  return { json: Option.getOrUndefined(decodeJson(text.success)) } as const;
});

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/**
 * How long an ask for an app document waits for the thread's snapshot to name it. A client reads
 * the thread's events on its own subscription, which can run ahead of the snapshot's refresh, so
 * the tool row that drew the app may be on screen a moment before `snapshot()` holds it.
 */
export const APP_DOCUMENT_WAIT = Duration.seconds(3);

/** The app a tool row of the thread names `attachmentId` for, once its snapshot holds the row. */
const appNamedBy = (handle: ThreadHandle, attachmentId: string) =>
  handle.snapshots().pipe(
    Stream.map((projection) => threadAppOf(projection, attachmentId)),
    Stream.filter((app) => app !== undefined),
    Stream.runHead,
    Effect.timeoutOption(APP_DOCUMENT_WAIT),
    Effect.map((found) => Option.getOrUndefined(Option.flatten(found))),
  );

/**
 * An MCP app's document the orchestration saved for an open session's thread, as
 * `mcpAppDocumentResponse` answers it, with the policy the tool row that names it declared and
 * nothing of the host's own; a `404` for a session that is not open, an id that is no saved
 * document of its thread (another thread's, an image, an upload: `isThreadDocumentId`), a
 * document no tool row of its thread names, and one that is not saved or not UTF-8.
 */
const savedAppDocument = Effect.fn('savedAppDocument')(function* (
  sessions: MachineSessions,
  asked: AppDocumentPath,
) {
  const { sessionId, attachmentId } = asked;
  const session = sessions.get(sessionId);
  if (session === undefined) return refused(404, `No session ${sessionId} is open.`);
  const none = refused(404, `Session ${sessionId} has no app document ${attachmentId}.`);
  // An id that can never name one is refused at once, rather than after the wait.
  if (!isThreadDocumentId(session.handle.snapshot().thread.id, attachmentId)) return none;
  const app = yield* appNamedBy(session.handle, attachmentId);
  if (app === undefined) return none;
  const bytes = yield* session.handle.appDocument(attachmentId);
  const html = bytes === null ? undefined : savedDocumentText(bytes);
  if (html === undefined) return none;
  const { body, headers } = mcpAppDocumentResponse({ html, csp: app.csp });
  const { 'Content-Type': contentType, ...rest } = headers;
  return HttpServerResponse.text(body, { status: 200, contentType, headers: rest });
});

/** The machine host's own routes, answered before the core looks at anything. */
const machineRoute = (sessions: MachineSessions) => (url: URL) => {
  const closing = sessionIdOfPath(url.pathname);
  const appDocument = appDocumentOfPath(url.pathname);
  const worktrees = url.pathname === MACHINE_WORKTREES_PATH;
  if (
    url.pathname !== MACHINE_SESSIONS_PATH &&
    closing === null &&
    appDocument === null &&
    !worktrees
  ) {
    return null;
  }
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (worktrees) {
      if (request.method !== 'GET') return HttpServerResponse.empty({ status: 405 });
      // A host with no worktrees folder makes none, and says nothing of any.
      if (sessions.worktrees === null) return refused(404, 'This host makes no worktrees.');
      return HttpServerResponse.jsonUnsafe(yield* sessions.worktrees.paths);
    }
    if (appDocument !== null) {
      if (request.method !== 'GET') return HttpServerResponse.empty({ status: 405 });
      return yield* savedAppDocument(sessions, appDocument);
    }
    if (closing !== null) {
      if (request.method !== 'DELETE') return HttpServerResponse.empty({ status: 405 });
      return (yield* sessions.close(closing))
        ? HttpServerResponse.empty({ status: 204 })
        : refused(404, `No session ${closing} is open.`);
    }
    if (request.method === 'GET') {
      return HttpServerResponse.jsonUnsafe({ sessions: sessions.list().map(view) });
    }
    if (request.method !== 'POST') return HttpServerResponse.empty({ status: 405 });
    const body = yield* jsonBody;
    if ('tooLarge' in body) return refused(413, 'The request is too large.');
    const asked = readOpenRequest(body.json);
    if ('problem' in asked) return refused(400, asked.problem);
    return yield* sessions.open(asked).pipe(
      Effect.map((session) => HttpServerResponse.jsonUnsafe(view(session), { status: 201 })),
      // A refusal that waits for the person's answer for the folder carries the question.
      Effect.catchTag('MachineRefused', (refusal) =>
        Effect.succeed(
          refused(
            409,
            refusal.reason,
            refusal.question === undefined
              ? undefined
              : { ...refusal.question, loads: [...refusal.question.loads] },
          ),
        ),
      ),
    );
  }).pipe(
    // A failure of the host's own: logged, answered `500`.
    Effect.catchCause((cause) =>
      Effect.logError(
        `Machine host ${url.pathname} failed; answered 500.`,
        Cause.pretty(cause),
      ).pipe(Effect.as(HttpServerResponse.empty({ status: 500 }))),
    ),
  );
};

/** Listens on the machine host's socket in the caller's scope; closing it stops the server. */
export const listenMachineHost = (
  options: MachineServerOptions,
): Effect.Effect<HostListening, HostListenError, Scope.Scope> => {
  const { sessions } = options;
  const access: HostAccess = {
    auth: MACHINE_HOST_AUTH,
    // No call before the socket is served (`httpSession: null`), so nothing asks these.
    verify: () => Effect.fail({ missing: true }),
    issueTicket: () => Effect.die(new Error('The machine host issues no tickets.')),
    admitSocket: (url) =>
      Effect.sync(() => {
        const sessionId = url.searchParams.get(SESSION_QUERY_PARAM) ?? '';
        const session = sessions.get(sessionId);
        return session === undefined
          ? { admitted: false, reason: `No session ${sessionId} is open.` }
          : {
              admitted: true,
              session: served(session),
              until: null,
              sessionEnd: { ended: session.handle.closed, reason: sessionClosedReason(sessionId) },
            };
      }),
    redactedUrlParams: [],
    route: machineRoute(sessions),
  };
  return listenHost({
    address: { socketPath: options.socketPath },
    access,
    httpSession: null,
    incomingFrameMaxBytes: SOCKET_FRAME_MAX_BYTES,
  });
};
