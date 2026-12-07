import type { HostHeaders } from '@consola/runner-protocol';
import {
  badGateway,
  documentNotFound,
  healthy,
  linkNotFound,
  notFound,
  passRefused,
  preflight,
  tooLarge,
  tooMany,
  unavailable,
} from '../domain/answers.js';
import { towardBrowser, towardHost } from '../domain/headers.js';
import { REQUEST_BODY_MAX_BYTES } from '../domain/limits.js';
import { bearerOf, judgePass } from '../domain/pass.js';
import type { PassClaims, PassRefusal } from '../domain/pass.js';
import {
  isHealthProbe,
  kindOf,
  PASS_PARAM,
  SOCKET_PATH,
  TICKET_PARAM,
  TICKET_PATH,
} from '../domain/requests.js';
import { sandboxLinkOfHost } from '../domain/sandboxLinks.js';
import { sessionOfHost } from '../domain/sessionHost.js';
import type { SessionAddress } from '../domain/sessionHost.js';
import { appDocumentServer } from './appDocuments.js';
import type { AppDocumentSettings } from './appDocuments.js';
import { atHost, boundedBody } from './forwarding.js';
import { sandboxLinkServer } from './sandboxLinks.js';
import type { SandboxLinkSettings } from './sandboxLinks.js';
import type {
  AddressTags,
  AppDocuments,
  Clock,
  GrantVerifier,
  LinkCookies,
  LinkGrantVerifier,
  Log,
  PassVerifier,
  SandboxLinks,
  SessionApi,
  SocketCheck,
  Timers,
  Upstream,
} from './ports.js';
import { routeBook } from './routeBook.js';
import type { Lookup, RouteBookLimits } from './routeBook.js';
import { revocations, socketWatch } from './sockets.js';
import { ticketBook, ticketRequests } from './tickets.js';

export type GatewayPorts = {
  api: SessionApi;
  passes: PassVerifier;
  addresses: AddressTags;
  upstream: Upstream;
  /** Ended sessions' saved app documents, from the API (42.45, CON-213). */
  documents: AppDocuments;
  /** App documents' grants, checked offline with the API's pass key. */
  grants: GrantVerifier;
  /** Sandbox links (42.49, CON-217): each one's route for a person, from the API. */
  links: SandboxLinks;
  /** Links' grants, checked offline with the API's pass key. */
  linkGrants: LinkGrantVerifier;
  /** The gateway's own cookie on a link's origin. */
  cookies: LinkCookies;
  clock: Clock;
  /** When a link's answer still being relayed is checked again. */
  timers: Timers;
  log: Log;
};

export type GatewaySettings = {
  /** The host name every session's address ends with (`hostSuffixOf`): `.sessions.localhost`. */
  hostSuffix: string;
  /** Bounds a test sets apart from the defaults (`domain/limits.ts`). */
  routes?: Partial<RouteBookLimits>;
  bodyMaxBytes?: number;
  /**
   * Saved app documents (42.45, CON-213): the host name every session's app origin ends with
   * (`hostSuffixOf` of `APP_DOCUMENTS_URL`: `.apps.localhost`) and the web app's origin, which
   * alone may frame one. Without it, no app origin is served.
   */
  appDocuments?: (AppDocumentSettings & { hostSuffix: string }) | undefined;
  /**
   * Sandbox links (42.49, CON-217): the host name every link's origin ends with (`hostSuffixOf`
   * of `SANDBOX_LINKS_URL`: `.links.localhost`) and the web app's origin, where a visit with no
   * cookie is sent. Without it, no link is served.
   */
  links?: (SandboxLinkSettings & { hostSuffix: string }) | undefined;
};

/**
 * What becomes of a socket's upgrade: refused with an answer before any upgrade (`refuse`);
 * upgraded and closed at once with a code, as the host closes a socket with no valid ticket, so
 * t3's client reads it as the host's (`close`); or relayed to the session's host, at `url`, with
 * the headers its sandbox needs, for the person whose pass the ticket was issued for (`relay`).
 */
export type UpgradeDecision =
  | { readonly kind: 'refuse'; readonly response: Response }
  | { readonly kind: 'close'; readonly code: number; readonly reason: string }
  | {
      readonly kind: 'relay';
      readonly url: string;
      readonly headers: HostHeaders;
      readonly socket: SocketCheck;
    };

/**
 * Which of the gateway's origins a request is at, for its access line: a session's address, a
 * session's app origin, a sandbox link's, or none of them. Never its host, path or query.
 */
export type AccessRoute = 'session' | 'app' | 'link' | 'other';

/** How the host closes a socket opened with no ticket it issued (`socketTickets.ts`). */
export const NO_TICKET_CLOSE = { code: 4401, reason: 'A valid socket ticket is required.' };

/** The most of a ticket's answer the gateway reads, in bytes: a ticket and a time. */
const TICKET_ANSWER_MAX_BYTES = 8 * 1024;

/** The answer's text, or null past `max` bytes or when it cannot be read. */
async function boundedText(response: Response, max: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) return '';
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  }
}

/** The ticket in a ticket's answer (t3's `AuthWebSocketTicketResult`), or null. */
function ticketOf(text: string): string | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { ticket } = value as { ticket?: unknown };
    return typeof ticket === 'string' && ticket !== '' ? ticket : null;
  } catch {
    return null;
  }
}

/** What a lookup that found no route answers. */
function missing(lookup: Exclude<Lookup, { kind: 'route' }>): Response {
  switch (lookup.kind) {
    case 'unknown':
      return notFound();
    case 'unavailable':
      return unavailable();
    case 'limited':
      return tooMany();
  }
}

/**
 * The gateway: every request to a session's address, and every socket's upgrade there, on
 * web-standard `Request` and `Response` alone, so any runtime that speaks them can serve it (the
 * Node adapter does now). In order, for a request:
 *
 * 1. **The address.** Its host name names the session and its tag (`sessionOfHost`), and the tag
 *    must be the API's (`AddressTags`, offline); any other address is 404, and nothing is asked of
 *    anyone, so an address nobody was given costs no lookup.
 * 2. **A preflight** is answered here, with what the host would allow, and never forwarded.
 * 3. **The pass**, for every request but the descriptor: `Authorization: Bearer`, its signature
 *    checked offline with the API's public key (`PassVerifier`), its claims by the host's rules
 *    for the address's session (`judgePass`), and its person not refused since by the API
 *    (`revocations`). A refused pass is t3's `401`, as the host answers it, and the request
 *    reaches nothing.
 * 4. **The body**, at most `REQUEST_BODY_MAX_BYTES` (413 past it).
 * 5. **The route**, asked of the API once per session and kept (`routeBook`): by a request with a
 *    verified pass on a budget of its own, by one with none (the descriptor, which t3's client
 *    reads first, with no token) on another, so pass-less requests never delay a verified one's.
 *    A ticket's request is limited per person, too (`ticketRequests`, 429).
 * 6. **Forwarding**, with the browser's end-to-end headers and the ones the sandbox needs
 *    (`towardHost`), and back without the hop's or the provider's (`towardBrowser`). A redirect, a
 *    `403`, `502`, `503` or `504` (what a sandbox's provider answers, never the host) or no answer
 *    at all is the gateway's own `502`, so nothing of the provider reaches the browser, and the
 *    route is asked again next time. A ticket the host issues is noted with the pass's person.
 *
 * A request at a session's app origin (`settings.appDocuments`, the same label under the app
 * documents' host name) is a saved MCP app document's and nothing else's: `appDocumentServer`
 * answers it, behind a grant, and it never reaches a host (42.45, CON-213).
 *
 * A request at a sandbox link's origin (`settings.links`, `<session id>-<port>` under the links'
 * host name) is that link's and nothing else's: `sandboxLinkServer` answers it, behind a grant
 * and then the gateway's cookie, and it reaches the sandbox's port, never a session's host
 * (42.49, CON-217). A socket's upgrade there is refused (404): a link carries no WebSocket yet.
 *
 * A socket's upgrade is the host's `/ws`, at a verified address, with a ticket the gateway saw
 * issued (`TICKET_PARAM`), never a pass; it is served from the route held (a ticket was issued
 * through it), never asking the API, relayed for the ticket's person, and held, so the sockets'
 * check can close it (`socketWatch`).
 *
 * `GET /healthz` on a host outside every configured gateway suffix (sessions, app documents and
 * sandbox links) is answered `200` `{"ok":true}` for Kubernetes probes and load-balancer health
 * checks, with no auth, no API call and nothing logged; `/healthz` on any gateway host is never
 * intercepted.
 */
export function createGateway(ports: GatewayPorts, settings: GatewaySettings) {
  const bodyMax = settings.bodyMaxBytes ?? REQUEST_BODY_MAX_BYTES;
  const routes = routeBook(ports, settings.routes);
  const tickets = ticketBook(ports.clock);
  const ticketAsks = ticketRequests(ports.clock);
  const refused = revocations(ports.clock);
  const watch = socketWatch(ports, { revoke: refused.revoke, forget: routes.forget });
  const documents =
    settings.appDocuments === undefined
      ? null
      : {
          hostSuffix: settings.appDocuments.hostSuffix,
          server: appDocumentServer(ports, settings.appDocuments),
        };
  const links =
    settings.links === undefined
      ? null
      : {
          hostSuffix: settings.links.hostSuffix,
          server: sandboxLinkServer(ports, settings.links),
        };
  const gatewaySuffixes = [settings.hostSuffix];
  if (documents !== null) gatewaySuffixes.push(documents.hostSuffix);
  if (links !== null) gatewaySuffixes.push(links.hostSuffix);

  /** The sandbox link `url` names, when links are served and its host is one's; else null. */
  const linkOf = (url: URL) =>
    links === null ? null : sandboxLinkOfHost(url.hostname, links.hostSuffix);

  const nowSeconds = () => Math.floor(ports.clock.nowMs() / 1000);

  /** The session address `url` names, once its tag checks; null for any other. */
  async function addressOf(url: URL): Promise<SessionAddress | null> {
    const address = sessionOfHost(url.hostname, settings.hostSuffix);
    if (address === null) return null;
    return (await ports.addresses.verify(address.sessionId, address.tag)) ? address : null;
  }

  async function admit(
    request: Request,
    sessionId: string,
  ): Promise<{ ok: true; claims: PassClaims } | { ok: false; reason: PassRefusal }> {
    const token = bearerOf(request.headers.get('authorization'));
    if (token === '') return { ok: false, reason: 'missing' };
    const claims = await ports.passes.verify(token);
    if (claims === null) return { ok: false, reason: 'invalid' };
    const verdict = judgePass(claims, sessionId, nowSeconds());
    if (!verdict.ok) return verdict;
    if (refused.isRevoked({ sessionId, personId: claims.sub })) {
      return { ok: false, reason: 'revoked' };
    }
    return { ok: true, claims };
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // Probes hit a pod IP, loopback or service name; a gateway origin is never intercepted here.
    if (isHealthProbe(request.method, url.pathname, url.hostname, gatewaySuffixes)) {
      return healthy();
    }
    // A sandbox link's origin serves that link and nothing else, never a session's host.
    const link = linkOf(url);
    if (links !== null && link !== null) return links.server.serve(request, link);
    if (links !== null && url.hostname.endsWith(links.hostSuffix)) return linkNotFound();
    // A session's app origin serves its saved documents and nothing else, never its host. A label
    // holds no dot, so a host is one origin's or the other's, whichever suffix ends the other.
    const appOrigin = documents === null ? null : sessionOfHost(url.hostname, documents.hostSuffix);
    if (documents !== null && appOrigin !== null) {
      const tagged = await ports.addresses.verify(appOrigin.sessionId, appOrigin.tag);
      return tagged ? documents.server.serve(request, appOrigin) : documentNotFound();
    }
    const address = await addressOf(url);
    if (address === null) return notFound();
    const { sessionId } = address;
    const kind = kindOf(request.method, url.pathname);
    if (kind === 'preflight') return preflight();

    let claims: PassClaims | null = null;
    if (kind === 'with-pass') {
      const admitted = await admit(request, sessionId);
      if (!admitted.ok) return passRefused(admitted.reason);
      claims = admitted.claims;
      if (url.pathname === TICKET_PATH && !ticketAsks.allow(claims.sub)) return tooMany();
    }
    const body = await boundedBody(request, bodyMax);
    if (body === null) return tooLarge();

    const found = await routes.lookup(sessionId, claims === null ? 'address' : 'pass');
    if (found.kind !== 'route') return missing(found);
    const target = atHost(found.route.hostUrl, `${url.pathname}${url.search}`);
    if (target === null) return notFound();

    let answer: Response;
    try {
      answer = await ports.upstream.send(
        new Request(target, {
          method: request.method,
          headers: towardHost(request.headers, found.route.headers),
          ...(body === undefined ? {} : { body }),
          redirect: 'manual',
        }),
      );
    } catch (error) {
      ports.log.warn(`session ${sessionId}: its host did not answer`, { sessionId, err: error });
      routes.doubt(sessionId);
      return badGateway();
    }
    if (
      (answer.status >= 300 && answer.status < 400) ||
      [403, 502, 503, 504].includes(answer.status)
    ) {
      await answer.body?.cancel().catch(() => undefined);
      ports.log.warn(
        `session ${sessionId}: its host's address answered ${answer.status}, not the host`,
        { sessionId, status: answer.status },
      );
      routes.doubt(sessionId);
      return badGateway();
    }

    const headers = towardBrowser(answer.headers);
    if (claims !== null && url.pathname === TICKET_PATH && answer.status === 200) {
      const text = await boundedText(answer, TICKET_ANSWER_MAX_BYTES);
      if (text === null) return badGateway();
      const ticket = ticketOf(text);
      if (ticket !== null) {
        tickets.record(ticket, { sessionId, personId: claims.sub, passExpiresAt: claims.exp });
      }
      return new Response(text, { status: 200, headers });
    }
    return new Response(answer.body, { status: answer.status, headers });
  }

  /** The origin `request` is at, by its host's suffix alone; null for a health probe. */
  function accessRouteOf(request: Request): AccessRoute | null {
    const { hostname, pathname } = new URL(request.url);
    if (isHealthProbe(request.method, pathname, hostname, gatewaySuffixes)) return null;
    if (links !== null && hostname.endsWith(links.hostSuffix)) return 'link';
    if (documents !== null && hostname.endsWith(documents.hostSuffix)) return 'app';
    if (hostname.endsWith(settings.hostSuffix)) return 'session';
    return 'other';
  }

  async function upgrade(request: Request): Promise<UpgradeDecision> {
    const url = new URL(request.url);
    // A link carries no WebSocket yet (a dev server's hot reload is left for later).
    if (links !== null && url.hostname.endsWith(links.hostSuffix)) {
      return { kind: 'refuse', response: linkNotFound() };
    }
    const address = await addressOf(url);
    if (address === null || url.pathname !== SOCKET_PATH) {
      return { kind: 'refuse', response: notFound() };
    }
    const { sessionId } = address;
    // A pass is never taken in a socket's URL, which logs and tools show: only a ticket.
    const owner = url.searchParams.has(PASS_PARAM)
      ? null
      : tickets.take(url.searchParams.get(TICKET_PARAM) ?? '');
    if (
      owner === null ||
      owner.sessionId !== sessionId ||
      owner.passExpiresAt <= nowSeconds() ||
      refused.isRevoked(owner)
    ) {
      return { kind: 'close', ...NO_TICKET_CLOSE };
    }
    // Its ticket was issued through a request that held the route: an upgrade never asks the API.
    const found = await routes.lookup(sessionId, 'held');
    if (found.kind !== 'route') return { kind: 'refuse', response: missing(found) };
    const target = atHost(found.route.hostUrl, `${url.pathname}${url.search}`);
    if (target === null) return { kind: 'refuse', response: notFound() };
    return {
      kind: 'relay',
      url: target.replace(/^http/, 'ws'),
      headers: found.route.headers,
      socket: { sessionId, personId: owner.personId },
    };
  }

  return {
    handle,
    upgrade,
    /**
     * Which origin a request is at, for its access line (`AccessRoute`); null for a health probe,
     * which logs nothing.
     */
    accessRouteOf,
    /** The sockets held, and the check that closes those the API refuses. */
    sockets: watch,
    /** A socket's host refused or dropped it at its address: ask the API for its route again. */
    doubt: routes.doubt,
    /**
     * Every sandbox credential the gateway holds now (each header value of the sessions' and the
     * links' routes it holds), so the composition's logger scrubs them from every line.
     */
    heldCredentials: (): string[] => [
      ...routes.credentials(),
      ...(links?.server.credentials() ?? []),
    ],
  };
}

export type Gateway = ReturnType<typeof createGateway>;
