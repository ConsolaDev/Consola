import { SANDBOX_LINK_GRANT_PARAM } from '@consola/runner-protocol';
import {
  linkForbidden,
  linkMethodRefused,
  linkNotFound,
  linkRedirect,
  linkRefused,
  linkTooLarge,
  linkTooMany,
  linkUnavailable,
  linkUnreachable,
} from '../domain/answers.js';
import {
  LINK_BODY_MAX_BYTES,
  LINK_REFUSED_FOR_MS,
  LINK_REQUEST_BURST,
  LINK_REQUESTS_PER_SECOND,
  LINK_ROUTE_FRESH_MS,
  LINK_ROUTES_MAX,
  LINK_USED_GRANTS_MAX,
} from '../domain/limits.js';
import {
  CLEAR_LINK_COOKIE,
  fromLink,
  grantPage,
  judgeLinkCookie,
  judgeLinkGrant,
  linkCookieClaims,
  linkCookieValues,
  mayReachLink,
  setLinkCookie,
  towardLink,
  withoutGrant,
} from '../domain/sandboxLinks.js';
import type { SandboxLinkAddress } from '../domain/sandboxLinks.js';
import { atHost, boundedBody } from './forwarding.js';
import type {
  Clock,
  LinkAnswer,
  LinkCookies,
  LinkGrantVerifier,
  Log,
  SandboxLinks,
  Timers,
  Upstream,
} from './ports.js';
import { ticketRequests } from './tickets.js';

export type SandboxLinkPorts = {
  links: SandboxLinks;
  linkGrants: LinkGrantVerifier;
  cookies: LinkCookies;
  upstream: Upstream;
  clock: Clock;
  timers: Timers;
  log: Log;
};

export type SandboxLinkSettings = {
  /** The host name every link's origin ends with (`.links.localhost`). */
  hostSuffix: string;
  /** The web app's origin (`WEB_URL`): where a visit with no cookie is sent to be granted one. */
  webOrigin: string;
  /** Bounds a test sets apart from the defaults (`domain/limits.ts`). */
  perSecond?: number;
  burst?: number;
  bodyMaxBytes?: number;
};

/** The statuses whose answer has no body: a `Response` refuses one for them. */
const NO_BODY = new Set([204, 205, 304]);

/**
 * The first-visit grants already used: each opens its link once, so one a log or a leak kept is
 * worth nothing after. A grant is known by its signature (EdDSA's is one per grant), and kept
 * until it would expire, at most `LINK_USED_GRANTS_MAX` at once.
 */
function usedGrants(clock: Clock) {
  const used = new Map<string, number>();
  return {
    /** Takes a grant for its one use; `used` when it was, `full` when no more can be remembered. */
    take(token: string, expSeconds: number): 'taken' | 'used' | 'full' {
      const signature = token.slice(token.lastIndexOf('.') + 1);
      const now = clock.nowMs();
      for (const [kept, until] of used) {
        if (until <= now) used.delete(kept);
      }
      if (used.has(signature)) return 'used';
      if (used.size >= LINK_USED_GRANTS_MAX) return 'full';
      used.set(signature, expSeconds * 1000);
      return 'taken';
    },
  };
}

/**
 * `body` relayed as it comes, until its link closes to the person: every `LINK_ROUTE_FRESH_MS` the
 * link is looked up again for them (`stillOpen`, the API asked once the last answer is stale), and
 * an answer still streaming (a server's events, a long poll) ends with an error once they were
 * removed, the link narrowed, or its session ended, as a socket's check closes a chat. While the
 * API does not answer, it goes on. Cancelled from the browser's side, the sandbox's is cancelled
 * too, and the watch stops.
 */
function watched(
  body: ReadableStream<Uint8Array>,
  stillOpen: () => Promise<boolean>,
  timers: Timers,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let stop: () => void = () => undefined;
  let over = false;
  const end = () => {
    over = true;
    stop();
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const check = () => {
        stop = timers.after(LINK_ROUTE_FRESH_MS, () => {
          void stillOpen().then(
            (open) => {
              if (over) return;
              if (open) return check();
              end();
              controller.error(new Error('The link is no longer open to its person.'));
              void reader.cancel().catch(() => undefined);
            },
            () => {
              if (!over) check();
            },
          );
        });
      };
      check();
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (over) return;
        if (done) {
          end();
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        end();
        controller.error(error);
      }
    },
    cancel(reason) {
      end();
      return reader.cancel(reason);
    },
  });
}

/**
 * The API's word on each link for each person, kept a little (`LINK_ROUTE_FRESH_MS` for a route,
 * `LINK_REFUSED_FOR_MS` for a refusal), so a page's many requests ask once, and one lookup per
 * link and person at a time. What the API could not answer is not kept: the next request asks.
 */
function linkRouteBook(ports: Pick<SandboxLinkPorts, 'links' | 'clock'>) {
  const held = new Map<string, { answer: LinkAnswer; until: number }>();
  const asking = new Map<string, Promise<LinkAnswer>>();
  return {
    async lookup(link: SandboxLinkAddress, personId: string): Promise<LinkAnswer> {
      const key = JSON.stringify([link.sessionId, link.port, personId]);
      const now = ports.clock.nowMs();
      const kept = held.get(key);
      if (kept !== undefined && kept.until > now) return kept.answer;
      const pending = asking.get(key);
      if (pending !== undefined) return pending;
      const asked = ports.links.route(link.sessionId, link.port, personId).then((answer) => {
        asking.delete(key);
        if (answer.kind === 'unavailable') {
          held.delete(key);
          return answer;
        }
        held.delete(key);
        held.set(key, {
          answer,
          until:
            ports.clock.nowMs() +
            (answer.kind === 'link' ? LINK_ROUTE_FRESH_MS : LINK_REFUSED_FOR_MS),
        });
        while (held.size > LINK_ROUTES_MAX) {
          const oldest = held.keys().next();
          if (oldest.done) break;
          held.delete(oldest.value);
        }
        return answer;
      });
      asking.set(key, asked);
      return asked;
    },

    /** Every sandbox header value of the links' routes held: credentials, while they are held. */
    credentials(): string[] {
      return [...held.values()].flatMap(({ answer }) =>
        answer.kind === 'link' ? Object.values(answer.route.headers) : [],
      );
    },
  };
}

/**
 * Sandbox links (42.49, CON-217), each on an origin of its own, on web-standard `Request` and
 * `Response` alone. For a request at a link's origin (`link`, read from its host):
 *
 * 0. **Who sent it.** A request another site's page sent (another session's link among them,
 *    since every link is one site with every other) is 403 before anything else
 *    (`mayReachLink`): only one from the link's own origin or from no page, a visit, or one from a
 *    link of the same session goes on.
 * 1. **A first visit** carries a grant (`SANDBOX_LINK_GRANT_PARAM`), which the API signed for one
 *    person and this link, for a minute: a visit alone (`GET`, `HEAD`; 405 otherwise), its
 *    signature checked offline (`LinkGrantVerifier`), its claims by `judgeLinkGrant` for the
 *    address's session and port (401, the API not asked, otherwise). It is taken once
 *    (`usedGrants`: a second visit with it is 401). The API is asked whether its
 *    person may open the link now, and the visit is answered with the gateway's own cookie
 *    (`setLinkCookie`) and sent to the same place without the grant, so the page never sees it.
 * 2. **Every other request** needs that cookie, for this link and not expired (its MAC the
 *    gateway's, checked by `LinkCookies`). Without one, a visit is sent to the web app's page for
 *    the link (`grantPage`), which asks the API for a grant for whoever is signed in there;
 *    anything else is 401.
 * 3. **Bounds**: each person's requests through links (`LINK_REQUESTS_PER_SECOND`, 429) and a
 *    request's body (`LINK_BODY_MAX_BYTES`, 413).
 * 4. **The API's word**, for the cookie's person, live, kept a few seconds (`linkRouteBook`): a
 *    refusal (the session ended, the person was removed, the link not shared with them) is 404
 *    and takes the cookie away; no answer is 503.
 * 5. **Forwarding** to the sandbox's port, with the sandbox's credential added and the gateway's
 *    cookie taken out (`towardLink`), and back with the page's own headers and cookies, never the
 *    gateway's cookie, a cookie for every link's host, or the sandbox's address (`fromLink`). Any
 *    status is the page's; nothing answering is the gateway's 502. An answer still streaming is
 *    looked up again every `LINK_ROUTE_FRESH_MS`, and ends once its person may no longer open the
 *    link (`watched`).
 *
 * Nothing is logged of a grant, a cookie, a person or a header: a line names the session's id,
 * the port and what became of it.
 */
export function sandboxLinkServer(ports: SandboxLinkPorts, settings: SandboxLinkSettings) {
  const bodyMax = settings.bodyMaxBytes ?? LINK_BODY_MAX_BYTES;
  const asks = ticketRequests(ports.clock, {
    perSecond: settings.perSecond ?? LINK_REQUESTS_PER_SECOND,
    burst: settings.burst ?? LINK_REQUEST_BURST,
  });
  const routes = linkRouteBook(ports);
  const grants = usedGrants(ports.clock);

  const nowSeconds = () => Math.floor(ports.clock.nowMs() / 1000);
  const isVisit = (request: Request) => request.method === 'GET' || request.method === 'HEAD';

  /** A first visit with a grant: the cookie, and the same place without the grant. */
  async function firstVisit(
    request: Request,
    url: URL,
    link: SandboxLinkAddress,
  ): Promise<Response> {
    if (!isVisit(request)) return linkMethodRefused();
    const token = url.searchParams.get(SANDBOX_LINK_GRANT_PARAM) ?? '';
    const claims = token === '' ? null : await ports.linkGrants.verify(token);
    if (claims === null || !judgeLinkGrant(claims, link, nowSeconds()).ok) return linkRefused();
    if (!asks.allow(claims.sub)) return linkTooMany();
    // Taken before the API is asked, so the same grant sent twice at once opens the link once.
    const taken = grants.take(token, claims.exp);
    if (taken === 'used') return linkRefused();
    if (taken === 'full') return linkTooMany();
    const found = await routes.lookup(link, claims.sub);
    if (found.kind === 'refused') return linkNotFound();
    if (found.kind === 'unavailable') return linkUnavailable();
    const cookie = await ports.cookies.make(linkCookieClaims(link, claims.sub, nowSeconds()));
    return linkRedirect(withoutGrant(url), { 'set-cookie': setLinkCookie(cookie) });
  }

  /** The person a request's cookie names for this link, or null. */
  async function personOf(request: Request, link: SandboxLinkAddress): Promise<string | null> {
    for (const value of linkCookieValues(request.headers.get('cookie'))) {
      const claims = await ports.cookies.read(value);
      if (claims !== null && judgeLinkCookie(claims, link, nowSeconds())) return claims.sub;
    }
    return null;
  }

  async function serve(request: Request, link: SandboxLinkAddress): Promise<Response> {
    const url = new URL(request.url);
    const where = `session ${link.sessionId} port ${link.port}`;
    // Before anything else: a request another session's page sent goes nowhere, whatever cookie
    // the browser put on it (`mayReachLink`).
    if (!mayReachLink(request.method, request.headers, link, settings.hostSuffix)) {
      ports.log.warn(`${where}: a request from another site's page was refused`, {
        sessionId: link.sessionId,
        port: link.port,
      });
      return linkForbidden();
    }
    if (url.searchParams.has(SANDBOX_LINK_GRANT_PARAM)) return firstVisit(request, url, link);

    const personId = await personOf(request, link);
    if (personId === null) {
      return isVisit(request) ? linkRedirect(grantPage(settings.webOrigin, link)) : linkRefused();
    }
    if (!asks.allow(personId)) return linkTooMany();
    const found = await routes.lookup(link, personId);
    if (found.kind === 'refused') return linkNotFound({ 'set-cookie': CLEAR_LINK_COOKIE });
    if (found.kind === 'unavailable') return linkUnavailable();

    const body = await boundedBody(request, bodyMax);
    if (body === null) return linkTooLarge();
    const target = atHost(found.route.url, `${url.pathname}${url.search}`);
    if (target === null) return linkNotFound();
    let answer: Response;
    try {
      answer = await ports.upstream.send(
        new Request(target, {
          method: request.method,
          headers: towardLink(request.headers, found.route.headers),
          ...(body === undefined ? {} : { body }),
          redirect: 'manual',
        }),
      );
    } catch (error) {
      ports.log.warn(`${where}: nothing in the sandbox answered`, {
        sessionId: link.sessionId,
        port: link.port,
        err: error,
      });
      return linkUnreachable();
    }
    const headers = fromLink(answer.headers, new URL(found.route.url).origin);
    if (NO_BODY.has(answer.status) || request.method === 'HEAD') {
      await answer.body?.cancel().catch(() => undefined);
      return new Response(null, { status: answer.status, headers });
    }
    if (answer.body === null) return new Response(null, { status: answer.status, headers });
    // Still relayed only while the link stays open to its person.
    const stillOpen = async () => (await routes.lookup(link, personId)).kind !== 'refused';
    return new Response(watched(answer.body, stillOpen, ports.timers), {
      status: answer.status,
      headers,
    });
  }

  return { serve, credentials: routes.credentials };
}

export type SandboxLinkServer = ReturnType<typeof sandboxLinkServer>;
