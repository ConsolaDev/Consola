import type { OpenAPIHono, RouteConfigToTypedResponse } from '@hono/zod-openapi';
import {
  getSession,
  issuePass,
  listSessions,
  readStartRequest,
  sessionOptions,
  startSession,
  stopSession,
} from '../../application/cloudSessions.js';
import type {
  AppDocumentAddressPorts,
  CloudSessionPorts,
  ConversationRecordStore,
  SandboxLinkPorts,
  SandboxLinkStore,
} from '../../application/ports.js';
import {
  listSandboxLinks,
  sandboxLinkAddress,
  setSandboxLinkScope,
} from '../../application/sandboxLinks.js';
import { appDocumentAddress, getSessionRecord } from '../../application/sessionRecords.js';
import type { SessionRecordAnswer } from '../../application/sessionRecords.js';
import { isSandboxLinkScope, readLinkPort } from '../../domain/sandboxLink.js';
import { behindCaller } from './caller.js';
import type { CallerCheck } from './caller.js';
import {
  getCloudSession,
  getCloudSessionOptions,
  getCloudSessionLinks,
  getCloudSessionRecord,
  listCloudSessions,
  postCloudSession,
  postCloudSessionAppDocumentAddress,
  postCloudSessionLinkAddress,
  postCloudSessionPass,
  postCloudSessionStop,
  putCloudSessionLinkScope,
} from './contract.js';

const NO_RUNNER = { error: 'no_runner' } as const;
const NOT_FOUND = { error: 'not_found' } as const;
const NO_LINK_ORIGIN = { error: 'no_link_origin' } as const;

/** A sealed record never changes, and is the person's to keep: no shared cache holds it. */
const SEALED_RECORD_CACHE = 'private, immutable';

/** A tag as an `ETag` writes it: quoted, strong. */
const entityTag = (tag: string) => `"${tag}"`;

/**
 * Whether `If-None-Match` names `tag`: `*`, or the tag among its list, weak or strong, compared
 * weakly as that header is.
 */
function namedIn(ifNoneMatch: string | undefined, tag: string): boolean {
  if (ifNoneMatch === undefined) return false;
  const quoted = entityTag(tag);
  return ifNoneMatch
    .split(',')
    .map((entry) => entry.trim())
    .some((entry) => entry === '*' || entry === quoted || entry === `W/${quoted}`);
}

/**
 * A sealed record's answer, as JSON text: its facts, then the record as the text its sealer
 * wrote, spliced in last and never parsed or written again, since it can be 32 MiB (parsing and
 * writing it back would hold the one event loop, the runner's socket included, for each read).
 * The facts are written with `JSON.stringify`, an object whose text ends with its `}`.
 */
function sealedRecordBody(answer: Extract<SessionRecordAnswer, { kind: 'sealed' }>): string {
  const { sealedBy, refusal, droppedAppDocuments } = answer.facts;
  const facts = JSON.stringify({ state: 'sealed', sealedBy, refusal, droppedAppDocuments });
  return `${facts.slice(0, -1)},"record":${answer.recordJson}}`;
}

/**
 * The cloud session routes, on `app`, each behind the caller check. Each hands its use case the
 * caller and never a workspace or a person from the request; the only body is `{ repository, harness }`,
 * whose shape the contract checks and whose values `readStartRequest` does. A pass is a
 * credential, so no answer of its route is kept by a cache (`no-store`), and nothing here logs it.
 *
 * The options are registered before the session by id, so `/api/cloud-sessions/options` is never
 * read as a session's id. A session's record is served as the app holds it, the record itself
 * as its sealer wrote it, never opened.
 */
export function cloudSessionRoutes(
  app: OpenAPIHono,
  deps: {
    caller: CallerCheck;
    ports: CloudSessionPorts;
    records: ConversationRecordStore;
    appDocuments: AppDocumentAddressPorts['appDocuments'];
    links: SandboxLinkStore;
    sandboxLinks: SandboxLinkPorts['sandboxLinks'];
  },
): void {
  const { caller, ports, records, appDocuments } = deps;
  const linkPorts: SandboxLinkPorts = {
    sessions: ports.sessions,
    clock: ports.clock,
    links: deps.links,
    sandboxLinks: deps.sandboxLinks,
  };
  app.openapi(behindCaller(caller, getCloudSessionOptions), async (c) => {
    const answer = await sessionOptions(ports, c.var.caller);
    switch (answer.kind) {
      case 'ok':
        return c.json({ repositories: answer.repositories, harnesses: answer.harnesses }, 200);
      case 'no_runner':
      case 'github_unavailable':
        return c.json({ error: answer.kind }, 503);
    }
  });

  app.openapi(behindCaller(caller, postCloudSession), async (c) => {
    const request = readStartRequest(c.req.valid('json'));
    if (!request.ok) return c.json({ error: 'invalid_request' } as const, 400);
    const answer = await startSession(ports, c.var.caller, request.value);
    switch (answer.kind) {
      case 'ok':
        return c.json(answer.session, 201);
      case 'no_runner':
      case 'github_unavailable':
        return c.json({ error: answer.kind }, 503);
      case 'repository_not_offered':
      case 'harness_not_offered':
        return c.json({ error: answer.kind }, 400);
      case 'no_model_key':
        return c.json({ error: 'no_model_key', harness: answer.harness } as const, 409);
    }
  });

  app.openapi(behindCaller(caller, listCloudSessions), async (c) =>
    c.json(await listSessions(ports, c.var.caller), 200),
  );

  app.openapi(behindCaller(caller, getCloudSession), async (c) => {
    const answer = await getSession(ports, c.var.caller, c.req.valid('param').sessionId);
    if (answer.kind === 'not_found') return c.json(NOT_FOUND, 404);
    return c.json(answer.session, 200);
  });

  // Typed by its contract by hand: a route with an answer that has no body (304) takes any
  // `Response`, which would let every answer here past the typecheck.
  type RecordAnswer = RouteConfigToTypedResponse<typeof getCloudSessionRecord>;
  app.openapi(behindCaller(caller, getCloudSessionRecord), async (c): Promise<RecordAnswer> => {
    const ifNoneMatch = c.req.header('if-none-match');
    const answer = await getSessionRecord(
      { sessions: ports.sessions, records },
      c.var.caller,
      c.req.valid('param').sessionId,
      (tag) => namedIn(ifNoneMatch, tag),
    );
    switch (answer.kind) {
      case 'not_found':
        return c.json(NOT_FOUND, 404);
      case 'ok':
        return c.json(answer.record, 200);
      case 'unchanged': {
        const unchanged = c.body(null, 304, {
          ETag: entityTag(answer.tag),
          'Cache-Control': SEALED_RECORD_CACHE,
        });
        // A 304 has no body (`null`: a Response refuses any other), which the library types `{}`.
        return unchanged as unknown as Extract<RecordAnswer, { _status: 304 }>;
      }
      case 'sealed': {
        const response = c.body(sealedRecordBody(answer), 200, {
          'Content-Type': 'application/json',
          ETag: entityTag(answer.tag),
          'Cache-Control': SEALED_RECORD_CACHE,
        });
        // The one cast: the body is a `sealed` CloudSessionRecord's JSON, written as text so the
        // record is never parsed (`sealedRecordBody`), which `c.json` would type. The HTTP suites
        // read it back with the contract's schema (`cloudSessions.test.ts`, `companyApp.test.ts`).
        return response as unknown as Extract<RecordAnswer, { _status: 200 }>;
      }
    }
  });

  app.openapi(behindCaller(caller, postCloudSessionStop), async (c) => {
    const answer = await stopSession(ports, c.var.caller, c.req.valid('param').sessionId);
    if (answer.kind === 'not_found') return c.json(NOT_FOUND, 404);
    return c.json(answer.session, 202);
  });

  app.openapi(behindCaller(caller, postCloudSessionPass), async (c) => {
    c.header('Cache-Control', 'no-store');
    const answer = await issuePass(ports, c.var.caller, c.req.valid('param').sessionId);
    switch (answer.kind) {
      case 'ok':
        return c.json(
          {
            pass: answer.pass,
            hostUrl: answer.hostUrl,
            via: answer.via,
            expiresAt: answer.expiresAt,
          },
          200,
        );
      case 'not_found':
        return c.json(NOT_FOUND, 404);
      case 'no_runner':
        return c.json(NO_RUNNER, 503);
    }
  });

  app.openapi(behindCaller(caller, postCloudSessionAppDocumentAddress), async (c) => {
    c.header('Cache-Control', 'no-store');
    const { sessionId, attachmentId } = c.req.valid('param');
    const answer = await appDocumentAddress(
      { sessions: ports.sessions, clock: ports.clock, records, appDocuments },
      c.var.caller,
      sessionId,
      attachmentId,
    );
    switch (answer.kind) {
      case 'ok':
        return c.json({ url: answer.url, expiresAt: answer.expiresAt }, 200);
      case 'not_found':
        return c.json(NOT_FOUND, 404);
      case 'no_app_origin':
        return c.json({ error: 'no_app_origin' } as const, 503);
    }
  });

  // Sandbox links (42.49, CON-217): a link's address carries a grant, so no answer is kept by a
  // cache, nor any of these, which say who may open what.
  app.openapi(behindCaller(caller, getCloudSessionLinks), async (c) => {
    c.header('Cache-Control', 'no-store');
    const answer = await listSandboxLinks(linkPorts, c.var.caller, c.req.valid('param').sessionId);
    switch (answer.kind) {
      case 'ok':
        return c.json({ links: answer.links }, 200);
      case 'not_found':
        return c.json(NOT_FOUND, 404);
      case 'no_link_origin':
        return c.json(NO_LINK_ORIGIN, 503);
    }
  });

  app.openapi(behindCaller(caller, putCloudSessionLinkScope), async (c) => {
    c.header('Cache-Control', 'no-store');
    const { sessionId, port: portParam } = c.req.valid('param');
    const { scope } = c.req.valid('json');
    if (!isSandboxLinkScope(scope)) return c.json({ error: 'invalid_request' } as const, 400);
    const port = readLinkPort(portParam);
    if (port === null) return c.json(NOT_FOUND, 404);
    const answer = await setSandboxLinkScope(linkPorts, c.var.caller, sessionId, port, scope);
    switch (answer.kind) {
      case 'ok':
        return c.json(answer.link, 200);
      case 'not_found':
        return c.json(NOT_FOUND, 404);
      case 'link_ended':
        return c.json({ error: 'link_ended' } as const, 409);
      case 'no_link_origin':
        return c.json(NO_LINK_ORIGIN, 503);
    }
  });

  app.openapi(behindCaller(caller, postCloudSessionLinkAddress), async (c) => {
    c.header('Cache-Control', 'no-store');
    const { sessionId, port: portParam } = c.req.valid('param');
    const port = readLinkPort(portParam);
    if (port === null) return c.json(NOT_FOUND, 404);
    const answer = await sandboxLinkAddress(linkPorts, c.var.caller, sessionId, port);
    switch (answer.kind) {
      case 'ok':
        return c.json({ url: answer.url, expiresAt: answer.expiresAt }, 200);
      case 'not_found':
        return c.json(NOT_FOUND, 404);
      case 'no_link_origin':
        return c.json(NO_LINK_ORIGIN, 503);
    }
  });
}
