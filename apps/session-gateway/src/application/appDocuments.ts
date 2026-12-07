import { mcpAppDocumentResponse } from '@consola/conversation/mcpApp';
import { APP_DOCUMENT_GRANT_PARAM, appDocumentOfPath } from '@consola/runner-protocol';
import {
  documentBroken,
  documentMethodRefused,
  documentNotFound,
  documentRefused,
  documentTooMany,
  documentUnavailable,
} from '../domain/answers.js';
import { judgeGrant } from '../domain/appDocuments.js';
import type { GrantRefusal } from '../domain/appDocuments.js';
import {
  DOCUMENT_READS_MAX,
  DOCUMENT_REQUEST_BURST,
  DOCUMENT_REQUESTS_PER_SECOND,
} from '../domain/limits.js';
import type { SessionAddress } from '../domain/sessionHost.js';
import type { AppDocuments, Clock, GrantVerifier, Log } from './ports.js';
import { ticketRequests } from './tickets.js';

export type AppDocumentPorts = {
  documents: AppDocuments;
  grants: GrantVerifier;
  clock: Clock;
  log: Log;
};

export type AppDocumentSettings = {
  /** The web app's origin (`WEB_URL`): the one page that may frame a document. */
  webOrigin: string;
  /** Bounds a test sets apart from the defaults (`domain/limits.ts`). */
  readsMax?: number;
  perSecond?: number;
  burst?: number;
};

/**
 * The saved app documents of ended sessions, each on its session's app origin (42.45, CON-213),
 * on web-standard `Request` and `Response` alone. For a request at an app origin whose tag the
 * gateway checked (`address`), in order:
 *
 * 1. **A read**: `GET` alone (405 otherwise), of a path that names one document
 *    (`appDocumentOfPath`, 404 otherwise).
 * 2. **The grant**, in the address (`APP_DOCUMENT_GRANT_PARAM`, since a frame loads by address
 *    alone): its signature checked offline (`GrantVerifier`), its claims by `judgeGrant` for the
 *    address's session and the path's document. A refusal is 401, and the API is not asked. The
 *    sockets' check's revocations are not read: it refuses every socket of a session that ended,
 *    so it would refuse the very person who watched the session end, and whether a person may
 *    still see the session is the API's to say, live, below.
 * 3. **Bounds**: each person's documents (`DOCUMENT_REQUESTS_PER_SECOND`, 429) and the reads at
 *    once across everyone (`DOCUMENT_READS_MAX`, 503).
 * 4. **The document**, asked of the API for the grant's person (`AppDocuments`), which answers it
 *    only while that person still sees the session, read live; and checked there against its
 *    entry's hash. None is 404; a copy that is not its entry's is 502, never served; no answer
 *    503.
 * 5. **The answer** is `mcpAppDocumentResponse`'s, with nothing of the gateway's own: the
 *    document behind the frame's bootstraps (its port to its host first, then the cookie stand-in
 *    and the colour scheme), the frame's sandbox and the policy the tool declared, as the API
 *    keeps it (never one from the request), as headers, only the web app's origin allowed to frame
 *    it (`frameAncestors`), no sniffing, no referrer and no caching.
 *
 * Nothing is logged of a grant, a person or a document: a line names a session's id and what
 * became of it.
 */
export function appDocumentServer(ports: AppDocumentPorts, settings: AppDocumentSettings) {
  const readsMax = settings.readsMax ?? DOCUMENT_READS_MAX;
  const asks = ticketRequests(ports.clock, {
    perSecond: settings.perSecond ?? DOCUMENT_REQUESTS_PER_SECOND,
    burst: settings.burst ?? DOCUMENT_REQUEST_BURST,
  });
  let reading = 0;

  const nowSeconds = () => Math.floor(ports.clock.nowMs() / 1000);

  async function admit(
    url: URL,
    document: { sessionId: string; attachmentId: string },
  ): Promise<{ ok: true; personId: string } | { ok: false; reason: GrantRefusal }> {
    const token = url.searchParams.get(APP_DOCUMENT_GRANT_PARAM) ?? '';
    if (token === '') return { ok: false, reason: 'missing' };
    const claims = await ports.grants.verify(token);
    if (claims === null) return { ok: false, reason: 'invalid' };
    const verdict = judgeGrant(claims, document, nowSeconds());
    if (!verdict.ok) return verdict;
    return { ok: true, personId: claims.sub };
  }

  async function serve(request: Request, address: SessionAddress): Promise<Response> {
    if (request.method !== 'GET') return documentMethodRefused();
    const url = new URL(request.url);
    const attachmentId = appDocumentOfPath(url.pathname);
    if (attachmentId === null) return documentNotFound();
    const { sessionId } = address;
    const admitted = await admit(url, { sessionId, attachmentId });
    if (!admitted.ok) return documentRefused();
    if (!asks.allow(admitted.personId)) return documentTooMany();
    if (reading >= readsMax) return documentUnavailable();

    reading += 1;
    let answer: Awaited<ReturnType<AppDocuments['appDocument']>>;
    try {
      answer = await ports.documents.appDocument(sessionId, attachmentId, admitted.personId);
    } finally {
      reading -= 1;
    }
    switch (answer.kind) {
      case 'unknown':
        return documentNotFound();
      case 'unavailable':
        return documentUnavailable();
      case 'refused':
        ports.log.warn(`session ${sessionId}: an app document was refused: ${answer.reason}`, {
          sessionId,
        });
        return documentBroken();
      case 'document': {
        const { entry, html } = answer.document;
        const response = mcpAppDocumentResponse({
          html,
          csp: entry.csp,
          frameAncestors: [settings.webOrigin],
        });
        return new Response(response.body, { status: 200, headers: response.headers });
      }
    }
  }

  return { serve };
}

export type AppDocumentServer = ReturnType<typeof appDocumentServer>;
