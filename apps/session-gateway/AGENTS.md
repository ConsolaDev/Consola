# AGENTS.md

This file guides coding agents working in `apps/session-gateway`
(`@consola/session-gateway`), Consola Cloud's session gateway. `CLAUDE.md`
imports it with `@AGENTS.md`, so Claude Code reads it too. The repository's
guide is the root `AGENTS.md`, and setup is in `README.md`. Paths below are
relative to `apps/session-gateway`.

## What it is

A cloud session's chat reaches its host, in a sandbox, only through this
gateway. So a sandbox's ports stay locked (E2B asks every request for the
sandbox's traffic token, which a browser's WebSocket cannot send), the host
faces no one but the gateway, the browser never sees a sandbox's address, and
there is one place that checks, limits and cuts a chat's connections.

It is deployed apart from the API (`apps/cloud-api`), which deploys many times
a day: whatever holds the open chats must be what changes least. So the
gateway knows no workspaces, factories or Slack, has no database, and asks the
API only four things (`apps/cloud-api/AGENTS.md`, "The session gateway"), with
a secret of its own (`GATEWAY_SECRET`):

- **where a session's host is** (`GET /api/gateway/sessions/{id}/route`):
  its address and the headers its sandbox needs, kept while the session runs,
  so an API deploy can only delay a session's first connection, which t3's
  client retries;
- **whether the sockets it holds may stay open**
  (`POST /api/gateway/sockets/check`), every few seconds, in one call: a
  session ended, or a person removed or no longer seeing it, closes theirs.
  While the API does not answer, every socket stays;
- **an ended session's saved MCP app document**
  (`GET /api/gateway/sessions/{id}/app-documents/{attachmentId}?personId=…`):
  the copy the runner carried out of the sandbox with the
  session's record, which the API checked as it sealed it, for the person a
  grant names, answered only while that person still sees the session (the
  API reads `member` live, as for sockets). `createAppDocuments`
  (`adapters/api/sessionApi.ts`, the `AppDocuments` port) reads the answer up
  to six times the largest document a record keeps (its JSON escapes at their
  worst), reads its entry as the record's frame reads one, and checks its text
  against the entry before it hands it on (`domain/appDocuments.ts`'s
  `appDocumentMismatch`: its UTF-8's length, and its SHA-256 with WebCrypto):
  a document that is not the one its entry names is `refused`, never served.
  The gateway serves it on the session's app origin (below, "How an app
  document goes");
- **a running session's sandbox link, for a person**
  (`GET /api/gateway/sessions/{id}/links/{port}?personId=…`):
  the address the sandbox's provider exposed that port at and the headers it
  needs (its credential), answered only while the session runs and the person
  may open the link, read live (still a member of the session's workspace, and
  the session's person or the link shared with the workspace). A 404 is a
  refusal, whatever its reason. `createSandboxLinks` (`adapters/api/sessionApi.ts`,
  the `SandboxLinks` port) reads the answer as strictly as a route (below, "How
  a sandbox link goes").

It never tells the browser anything of the API or the sandbox, and it relays
bytes: an open chat depends on the gateway and the host alone.

## How a request goes

Each running session is reached at an address of its own,
`SESSION_GATEWAY_URL` with the session's id and its address tag as the first
label of its host (`https://<session id>-<tag>.sessions.<domain>`;
`http://<id>-<tag>.sessions.localhost:3200` in development, which browsers
send to loopback with no DNS). The chat keeps only an address's origin, so the
host name is what names the session (`domain/sessionHost.ts`).

**Which host a request names** is read once, by the Node adapter, into the
web-standard request's URL (`requestOf`), and everything else (a session's,
an app document's or a link's lookup, the health check, the access line) reads
that URL alone. It is `Host`'s, or, with `FORWARDED_HOST_HEADER` set (below,
"Configuration"), that header's alone, for requests and sockets' upgrades
alike: a proxy in front (Cloudflare's Worker before Cloud Run, where `Host` is
the service's own `*.run.app` name) always sets it to the host the browser
asked for. Then a request without it names no host the gateway serves
(`NO_HOST`, under the reserved `.invalid`), so it is refused as an unknown host
is, never read from `Host` instead; a value that is no host is 400, as a bad
`Host` is; and the header, the proxy's, is dropped from the request, so it
reaches no sandbox. Nothing else in the gateway needs the browser's own scheme
or address: its redirects are paths of the same origin or the web app's
(`WEB_URL`), its cookie names no `Domain`, who sent a link's request is read
from `Origin`, `Referer` and `Sec-Fetch-*`, and every limit counts a person or
the gateway's own lookups, never a client's address.

**The address tag** is the API's signature of the session's id: the first 80
bits, in hex (`ADDRESS_TAG_LENGTH`, 20 characters), of the HMAC-SHA256 of the
id under a key both derive from `GATEWAY_SECRET` (HKDF-SHA256, no salt,
`consola session gateway address v1`, 32 bytes; the API's `gatewayAddresses`,
the gateway's `adapters/address`, WebCrypto, compared in constant time). Why:
a client reads the descriptor first, with no token
(`@consola/conversation-client`'s `authorization/remote.ts`, as t3's
`authorizeBearer` → `verifyDirectEndpoint` did), so the first
request for a session the gateway holds no route for has no pass to prove
anything. Without a tag, anyone could spend the gateway's lookups, and the
API's time, by naming made-up sessions, and every new chat would wait. With
it, an address nobody was given is refused offline, before anything else,
whatever it carries, and no lookup is ever made for it. The session's id is
42 characters at most, so the label stays a host's (63).

In order (`application/gateway.ts`):

1. **The address.** A host name that is no session's address, or whose tag
   is not the API's, is 404, and nothing is asked of anyone. One answer comes
   before it: `GET /healthz` on a host under no gateway suffix (below, "Health
   check").
2. **A preflight** (`OPTIONS`) is answered by the gateway, with what the host
   allows (t3's browser API CORS: any origin, no cookies), and never forwarded.
3. **The pass.** Every request but the descriptor
   (`GET /.well-known/consola/environment`; t3's `/.well-known/t3/environment`,
   which the host no longer answers, is like any other request here) needs
   `Authorization: Bearer <pass>`,
   as the host does (`packages/host/src/adapters/hostHttp.ts`). The gateway
   checks it itself, offline, before anything reaches the host: its
   signature with the API's public key (`PASS_PUBLIC_KEY`, EdDSA alone,
   `adapters/pass`), its `typ` and claims by the protocol's reader, and the
   host's rules (`domain/pass.ts`: the pass's `sid` must be the address's
   session, `exp <= now` is expired, 60 s of skew for `iat` only), and that
   the API has not refused its person for the session since (`revocations`).
   A refusal is t3's `401` `EnvironmentAuthInvalidError`, exactly as the host
   words it (`missing_credential`, else `invalid_credential`), so
   `@consola/conversation-client` reads it as the host's and asks the API for
   a new pass. The
   request reaches nothing, and the API is not even asked where the host is.
4. **The body**, at most `REQUEST_BODY_MAX_BYTES` (1 MiB; 413 past it).
5. **The route** (`application/routeBook.ts`): asked of the API once per
   session; used for `ROUTE_FRESH_MS` (5 minutes), then asked again by the next
   new request that may ask, the route held kept while the API does not
   answer; an id the API does not know is kept unknown for `UNKNOWN_FOR_MS`
   (10 s); one lookup per session at a time; at most `ROUTES_MAX` held. Who
   may ask is the request's right (`LookupRight`): a request with a verified
   pass, on a budget of its own (`PASS_LOOKUPS_PER_SECOND`,
   `PASS_LOOKUP_BURST`) that nothing else spends; a request with no pass (the
   descriptor), at a verified address only, on another
   (`ADDRESS_LOOKUPS_PER_SECOND`, `ADDRESS_LOOKUP_BURST`), so pass-less
   requests never delay a verified one's lookup; a socket's upgrade never
   (`held`: its ticket was issued through a request that held the route).
   Past a budget, a session with a route held keeps it, and one without is
   429.
6. **Forwarding** (`domain/headers.ts`): to the host's address (the path
   joined as text, and checked to stay at that origin), with the browser's
   end-to-end headers and the sandbox's (`towardHost`), never a hop's, a
   cookie, a proxy's (`forwarded`, `x-forwarded-*`, `x-real-ip`), what the
   edge and Cloud Run add (`cf-*`, `EDGE_HEADERS`: `cdn-loop`,
   `x-serverless-authorization`, `x-cloud-trace-context`; `cf-connecting-ip`
   is the person's address), the request's id (`x-request-id`) or the browser's
   `accept-encoding` (the gateway asks for the body as it is). Back, the answer streams with no hop's headers,
   cookies, `server`, `via`, `alt-svc` or the provider's `e2b-*`/`x-e2b-*`
   (`towardBrowser`). A redirect, a `403`, `502`, `503` or `504` (what a
   sandbox's provider answers, never the host) or no answer is the gateway's
   own `502`, which names nothing of the provider, and the route is asked
   again next time (`doubt`).
7. **A ticket.** Ticket requests (`POST /api/auth/websocket-ticket/rpc`) are
   limited per person, the pass's `sub`, across sessions
   (`ticketRequests`: `TICKET_REQUESTS_PER_SECOND`, `TICKET_REQUEST_BURST`;
   429 past them). When the host answers one, the gateway notes whose ticket
   it is: the pass's person (`application/tickets.ts`, 30 s, never logged).
   Each person holds at most `TICKETS_PER_PERSON_MAX` (4) for a session, their
   own oldest dropped first, so one who asks in a loop pushes out only their
   own tickets, never anyone else's; `TICKETS_MAX` across everyone is a last
   resort.

## How a socket goes

A socket is the host's `GET /ws` upgrade, at a verified address, with a
ticket in `wsTicket`, never a pass (one in a `pass` parameter is refused, as
the host refuses it). It goes through with no pass, but only with a ticket the
gateway saw issued, for the address's session, whose pass has not expired and
whose person is not refused: the gateway takes the ticket (once), so it knows
whose socket it is. It is served from the route held, never asking the API.
Otherwise the socket is upgraded and closed with `4401` (`A valid socket
ticket is required.`), as the host closes one, and the client asks for a new
ticket, through the gateway: a ticket issued before the gateway restarted is
such a one.

The Node adapter (`adapters/node/server.ts`) relays it with `ws`, frame by
frame, to the host's `/ws` with the same query and the sandbox's headers on
the upgrade:

- **Frames** over `SOCKET_FRAME_MAX_BYTES` (16 MiB) from either side close the
  socket (1009) before they are read (an attachment goes up as chunks of
  512 KiB, each a frame of its own, `@consola/conversation`'s "An attachment's
  upload", so neither this cap nor the request body's is raised for it), and a side that does not keep up
  (`SOCKET_BUFFER_MAX_BYTES` unsent) closes it (1013). No compression is
  negotiated on either side.
- **Closes** go through as they came: the host's `4401` at a pass's end reaches
  the chat, which asks the API for a new pass.
- **A host that refuses the upgrade** (the provider's `403`, say) is the
  gateway's own `502`; its answer is never relayed.
- **The sockets' check** (`application/sockets.ts`): every socket is held by
  its session and person; every `SOCKET_CHECK_EVERY_MS` (5 s) the gateway asks
  the API about each distinct pair, in batches of `SOCKET_CHECK_BATCH` (500).
  A pair answered `keep: false` is closed with `4403` (`This session is no
  longer open to you.`), refused for `REVOKED_FOR_MS` (a pass's lifetime and
  the skew), so a person removed cannot reopen it with a pass they still hold,
  and its session's route is forgotten. A pair the answer leaves out stays.
  While the API does not answer, every socket stays, and the gateway says so
  once, not at every check.
- **Stopping** the gateway closes every socket with 1001, and the client opens
  it again (its supervisor retries with growing delays), through the gateway
  once it is back.

## How an app document goes

An MCP app's document is untrusted HTML, and in the cloud the session's host
runs in the sandbox, where the agent can change what it serves. So no browser
loads one from the sandbox: the gateway serves the copy the runner carried out
with the session's record, which the API keeps, on an origin used for that
session's app documents only: `APP_DOCUMENTS_URL` with the session's id and
its address tag as the first label of the host
(`https://<id>-<tag>.apps.<domain>`; `http://<id>-<tag>.apps.localhost:3200` in
development, which browsers send to loopback with no DNS), under a host name
the sessions' addresses never use (`config.ts` and the API's `config.ts` refuse
the same one). So the document can read no cookie, pass or storage of the web
app or of a session's address; and since it is served sandboxed, at an opaque
origin, none of its own origin's either. A session's address never serves a
document, and an app origin never reaches a host: a label holds no dot, so a
host is the one's or the other's (`createGateway`'s `handle`).

A frame loads its document by address alone (an `<iframe src>` carries no
header), so who may load it is said by a **grant** in the address
(`APP_DOCUMENT_GRANT_PARAM`, `grant`). The API signs one when the person's
page asks it for the document's address
(`POST /api/cloud-sessions/{id}/app-documents/{attachmentId}/address`), once
it checked the person sees the session and its record keeps the document: the
protocol's `AppDocumentGrantClaims` (`sub` the person, `sid` the session, `att`
the attachment id), for a minute (`APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS`),
EdDSA with the pass key under `APP_DOCUMENT_GRANT_TYPE` and an `aud` of its
own, so no pass is a grant and no grant a pass (the session host refuses one).
It is not a pass: a pass is never taken in a URL. A grant in one names one
document the frame already holds, so one an app sends elsewhere opens nothing
more, and only for a minute.

In order (`application/appDocuments.ts`, `appDocumentServer`), for a request at
an app origin:

1. **The address.** Its label names the session and its tag, which must be
   the API's (`AddressTags`, the same tag as the session's address); any other
   is 404, and nothing is asked of anyone.
2. **A read**: `GET` alone (405, `Allow: GET`), of a path that names one
   document (`/<attachment id>`, `appDocumentOfPath`; 404 otherwise).
3. **The grant**, checked offline (`adapters/pass`'s `createGrantVerifier`,
   with the pass key's public half, EdDSA alone, `readGrant`), then
   `judgeGrant` (`domain/appDocuments.ts`): its `sid` the address's session,
   its `att` the path's document, `exp <= now` expired, the pass's skew for
   `iat` only. Any refusal is 401, and the API is not asked. The sockets'
   check's revocations are not read here: that check refuses every socket of
   a session that ended, so it would refuse the very person who watched the
   session end, as its record seals. Whether the person still sees the
   session is the API's to say, live, for each document (step 5).
4. **Bounds**: each person's documents (`DOCUMENT_REQUESTS_PER_SECOND`,
   `DOCUMENT_REQUEST_BURST`; 429 past them), and the reads at once across
   everyone (`DOCUMENT_READS_MAX`; 503 past it), since each holds a document of
   a few megabytes while it is checked.
5. **The document**, asked of the API for the grant's person (above, the
   third ask): 404 when the API answers none (the person no longer sees the
   session, or no such document is kept), 502 for a copy that is not its
   entry's (logged by the session's id and the reason, never a byte), 503
   while the API does not answer.
6. **The answer** is `@consola/conversation/mcpApp`'s `mcpAppDocumentResponse`,
   with nothing of the gateway's own: the document behind the frame's
   bootstraps (its port to its host first, then the cookie stand-in and the
   colour scheme), and as headers the frame's sandbox, the tool's policy as the
   API keeps it (never one from the request; it carries `form-action 'none'`),
   `frame-ancestors` the web app's origin alone (`WEB_URL`), no sniffing, no
   referrer and `no-store`. No CORS header, so no page of another origin reads
   it. The gateway's own refusals there are a line of plain text, `nosniff` and
   `no-store` (`domain/answers.ts`'s `document*`).

A live session's documents are in its sandbox alone until its record is
sealed, so the API gives no address for one, and its apps show as plain rows.

## How a sandbox link goes

A sandbox link is a server an agent runs in a running session's sandbox on a
port of its own (a dev server, a preview), which it asked for with Consola's
`consola_sandbox_link` tool and the conversation shows as a card. The sandbox
stays locked: the browser reaches the port only here, on an origin of the
link's own, `SANDBOX_LINKS_URL` with `<session id>-<port>` as the first label
of the host (`https://<id>-<port>.links.<domain>`;
`http://<id>-<port>.links.localhost:3200` in development), under a host name
neither the sessions' addresses nor the app origins use (`config.ts` refuses
either). So a link's page, which is the agent's to write and untrusted, reads
no cookie or storage of the web app, a session's address, an app document or
another link, and a link origin never reaches a session's host, nor a
session's address a link (`createGateway`'s `handle`, by the host's suffix).
The label needs no tag: nothing past it is reached without a grant or the
gateway's cookie, both checked offline.

A browser's visit carries no header, so a person's first visit carries a
**grant** in its address (`SANDBOX_LINK_GRANT_PARAM`, `consola_link_grant`),
which the API signs when the person's page asks it for the link's address
(`POST /api/cloud-sessions/{id}/links/{port}/address`): the protocol's
`SandboxLinkGrantClaims` (`sub` the person, `sid` the session, `port`), for a
minute, EdDSA with the pass key under `SANDBOX_LINK_GRANT_TYPE` and an `aud`
of its own, so no pass or app document grant is one, nor one either of them.
The gateway trades it for a **cookie of its own** on the link's origin, which
every later request carries.

In order (`application/sandboxLinks.ts`, `sandboxLinkServer`), for a request at
a link's origin:

1. **The address.** Its label is read with the protocol's `sandboxLinkOfLabel`
   (`domain/sandboxLinks.ts`' `sandboxLinkOfHost`); a host under the links'
   name that names no link is 404, and nothing is asked of anyone.
2. **Who sent it** (`mayReachLink`), before anything else. Every link's origin
   is one site with every other's (`*.links.<domain>` is one site unless it is
   on the Public Suffix List, and `*.links.localhost` always is), so
   `SameSite=Lax` lets one link's page send another link's cookie: a page an
   agent in one session wrote could post, as the person, to another session's
   link (theirs, or a teammate's they were shared), and read the answer where
   that server allows it. So a request goes on only when:
   - the browser says it came from the link's own origin or from no page
     (`Sec-Fetch-Site` `same-origin` or `none`), or sends no fetch metadata at
     all, as an older browser does;
   - it is a top-level visit: a `GET` or `HEAD` navigation of the window
     itself (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`), which
     takes the person to the page and is the page's to answer; never a frame,
     in which another link's page could lay its own over the link's and time
     the person's press;
   - or it was sent from a link of the same session, by its `Origin`, or by
     its `Referer` when it has none (a frontend on one port calling, or
     framing, its own server on another).

   Everything else (another session's page, another site, the web app, a
   sender hidden by `Origin: null` or no referrer) is 403, logged by the
   session's id and port alone, and reaches nothing.
3. **A first visit** (`?consola_link_grant=`): `GET` or `HEAD` alone (405), its
   grant checked offline (`adapters/pass`'s `createLinkGrantVerifier`, EdDSA
   alone, `readLinkGrant`), then `judgeLinkGrant`: its `sid` and `port` the
   address's, `exp <= now` expired, the pass's skew for `iat` only. Any refusal
   is 401, and the API is not asked. A grant is taken once (`usedGrants`, by
   its signature, kept until it would expire, at most `LINK_USED_GRANTS_MAX`
   live ones, past which a visit is 429 rather than a used grant forgotten): the
   same grant again is 401, so one a log or a leak kept opens nothing. Several
   gateways do not share what they took. Then the API is asked whether the grant's
   person may open the link now (404 if not, 503 while it does not answer),
   and the visit is answered `303` to the same place without the grant (a path
   of the same origin, never `//…`, `withoutGrant`), with `Set-Cookie:
   __Host-consola-link=…; Path=/; Max-Age=3600; HttpOnly; Secure;
   SameSite=Lax`, `no-store` and `no-referrer`. The grant never reaches the
   page or the sandbox.
4. **The cookie** (`LINK_COOKIE`, `__Host-consola-link`): `__Host-`, so the
   browser takes it only `Secure`, on `/`, with no `Domain`, and no other host
   can set one for this one; `HttpOnly`, so the page's script never reads it;
   `Lax`, so a visit from the web app's page carries it. Its value is
   `base64url(JSON { sid, port, sub, exp })`, a dot, and the `base64url` of the
   HMAC-SHA256 of the first part under a key derived from `GATEWAY_SECRET`
   (HKDF-SHA256, no salt, `consola sandbox link cookie v1`, 32 bytes;
   `adapters/cookie/linkCookies.ts`, WebCrypto, compared in constant time), so
   only the gateway makes one; it lives an hour (`LINK_COOKIE_SECONDS`), then
   the next visit is granted again. Only cookies of exactly that name are
   read, a few at most (`LINK_COOKIE_TRIES`), and one counts only for the
   address's session and port, unexpired (`judgeLinkCookie`). With none, a
   visit (`GET`, `HEAD`) is sent `303` to the web app's page for the link
   (`grantPage`: `<WEB_URL>/#/links/<session id>/<port>`), which asks the API
   for a grant for whoever is signed in there and comes back with it;
   anything else is 401.
5. **Bounds**: each person's requests through links, across them all
   (`LINK_REQUESTS_PER_SECOND` 50, `LINK_REQUEST_BURST` 200: a page's scripts
   and images; 429 past them), and a request's body (`LINK_BODY_MAX_BYTES`,
   8 MiB; 413).
6. **The API's word**, for the cookie's person, live (the fourth ask, above),
   kept a little per link and person (`linkRouteBook`): a route for
   `LINK_ROUTE_FRESH_MS` (10 s), so a page's many requests ask once and a
   person removed, a link narrowed or a session ended is shut out within that;
   a refusal for `LINK_REFUSED_FOR_MS` (5 s); one lookup per link and person at
   a time; at most `LINK_ROUTES_MAX` held. A refusal is 404 and takes the
   cookie away (`Max-Age=0`); no answer is 503.
7. **Forwarding** to the link's address (the path joined as text and checked to
   stay at that origin), with the browser's end-to-end headers and cookies but
   the gateway's own, and the sandbox's headers added (`towardLink`); never a
   hop's, a proxy's (`forwarded`, `x-forwarded-*`, `x-real-ip`), what the edge
   and Cloud Run add (as toward a host: a link's page is untrusted code), the
   request's id or the browser's `accept-encoding`. So
   the person's credential never reaches the sandbox, and the sandbox's never
   reaches the browser. Back (`fromLink`), the page's own headers and status as
   they are (its redirects and errors are the page's), less a hop's, the
   server's (`server`, `via`, `alt-svc`) and the provider's (`e2b-*`,
   `x-e2b-*`); its `Set-Cookie`s each as a header of its own (the Node adapter
   writes `getSetCookie()`), less any that names the gateway's cookie, in any
   case, has no name (sent back as its value alone, `=__Host-consola-link=x`
   would read as the gateway's), or carries a `Domain` (which would set it for
   every link's host); and an absolute `Location` on the sandbox's own origin
   as the same path on the link's, so the sandbox's address never reaches the
   browser. Nothing answering on the port is the gateway's 502. No CORS header
   is added.
8. **An answer still streaming** (a server's events, a long poll) is watched
   (`watched`): every `LINK_ROUTE_FRESH_MS` the link is looked up again for its
   person (step 6, so the API is asked once the last answer is stale), and the
   answer ends, cut off, once they may no longer open it (removed, the link
   narrowed, the session ended); while the API does not answer it goes on, as a
   socket does. The check runs on the `Timers` port (the composition's runtime
   timers, a test's own), and stops when the answer ends either way.

**Not yet**: a WebSocket through a link (a dev server's hot reload) is refused
(404) at a link's origin; the page loads, and reloads by hand.

**A separate site is required, not advised.** The links' host must be on a
registrable domain of its own, or a name on the Public Suffix List, and never
share a site with the web app or the API (`*.links.consola.dev` beside
`app.consola.dev` would). The reason: a link's page is the agent's, and its
script can set a cookie for its parent domain (`document.cookie = '…;
Domain=…'`), which the gateway's `Set-Cookie` filter cannot see. On a site
shared with the web app, such a page could shadow Better Auth's session cookie
(its name has no `__Host-` prefix), so the person would be signed in as
someone else (a login CSRF), or flood the web app's domain with cookies until
it answers no request; and the web app's `SameSite=Lax` cookies would go with
its requests and frames. On a public suffix, a page sets cookies only for its
own host. Without it, every link is still one site with every other (step 2
is what stops one link's page from acting on another's). The config refuses
the plain mistakes it can see (a links host under or above the sessions' or
the app origins', or holding the web app's host), but not a shared registrable
domain, which needs the Public Suffix List. It also needs a wildcard DNS name
and certificate (`*.links.<domain>`), and any access log in front of it must
drop `?consola_link_grant=`.

**In development**, `*.links.localhost` is one site with the web app's
`localhost:5175`: fine on a developer's machine, never a deployment. The
gateway's cookie is `Secure` on `http://`, which Chrome and Firefox take on
`localhost` and its subdomains; Safari does not, so a link opened in Safari in
development is sent to the web app for a grant again and again. Use another
browser locally.

## Health check

`GET /healthz` on any host not under a configured gateway suffix
(`SESSION_GATEWAY_URL`, `APP_DOCUMENTS_URL`, `SANDBOX_LINKS_URL`) — a pod IP,
loopback (`127.0.0.1`, `localhost`, `[::1]`) or Kubernetes service name — is
answered `200` `{"ok":true}` (`content-type: application/json`,
`cache-control: no-store`) by the web-standard core (`domain/requests.ts`'s
`isHealthProbe`, `domain/answers.ts`'s `healthy`), with no auth, no API call
and nothing logged, for Kubernetes probes and AWS ALB target group health
checks. Requests to `/healthz` on any gateway host (valid or not) are never
intercepted, so session, app-document and sandbox-link origins keep their own
routing and auth (a sandbox dev server can serve its own `/healthz`). Non-`GET`
methods and WebSocket upgrades to `/healthz` return `404`. With
`FORWARDED_HOST_HEADER` set, a probe that carries no such header (Cloud Run's
startup probe) names no host, and so is answered here, whatever its `Host`.

## What is never logged or forwarded

The gateway's secret goes only to the API, in a header, with redirects
refused. A pass goes only to the session's host, in the header it came in. A
sandbox's headers go only to its host (or its link's port), never to the
browser. A link's cookie goes to no sandbox: it is taken out of every request
the gateway forwards there. Nor does the request's id (`x-request-id`).

The gateway logs through `@consola/logging`
(`packages/logging/AGENTS.md`): one JSON line per event, from the one logger `main.ts` makes with
`createLog` and hands in as the core's `Log` port. A line names a session's id
(and a link's port), what became of it, and a failure's cause as `err`, its
message and stack whole. No line names the secret, a pass, a ticket, a grant,
a grant's person, a cookie, a sandbox's header or a byte of an app document.
Two things hold that. The gateway never passes one to the log, as a field or
in a message. And the logger redacts credential keys and scrubs every line of
what a cause may quote: the secrets `gatewaySecrets` reads for each line
(`GATEWAY_SECRET`, and every sandbox credential the gateway holds, each header
value of the sessions' and links' routes it holds, `heldCredentials`, for as
long as it holds them), a URL's query string (so a `?grant=` address loses its
grant), URL user info and a `Bearer` credential. The address tags' and links'
cookies' keys are derived from the secret as bytes that never become text.
`gateway.test.ts` fails when the configuration gains a field whose name looks
secret that `gatewaySecrets` leaves out.

Every request and socket upgrade runs as its request's id
(`adapters/node/server.ts`): the caller's `x-request-id` when it is a plain
token, else a new one. Every line it logs carries the id, its answer names it
(a 500, a refused upgrade and the `101` included), and an answer from a host
or a link carries the gateway's `x-request-id`, never the sandbox's own: a
sandbox is untrusted, and that id is the one a person quotes. It logs one
access line once it is answered: its method, the kind of origin it is at
(`session`, `app`, `link` or `other`, `accessRouteOf`), its status and how
long it took, never its host, path, query or headers. A health probe logs
nothing.

A grant travels in an app document's address (`?grant=`), since a frame
loads by address alone, and a link's first visit carries one too
(`?consola_link_grant=`). The gateway never logs a URL, but whatever stands in
front of it may: the edge, a load balancer or a proxy that writes access logs
must strip the query string (or at least `grant` and `consola_link_grant`) of
every request to an app origin or a link's. A logged grant gives no one more
than the document or the link it names, for at most a minute and only while
its person still may open it, but it is still a credential.

## The rings

Imports point inward only, and `src/boundary.test.ts` fails on any that does
not. The core runs on any runtime that speaks web-standard `Request` and
`Response`, so a Cloudflare Worker adapter can come later with no change to
it.

- `src/domain/` holds the rules and the values they speak of: which session an
  address names, what a request needs, the pass's rules, which headers cross,
  a sandbox link's address, grant, cookie and headers (`sandboxLinks.ts`), the
  gateway's own answers and its bounds (`limits.ts`).
- `src/application/` holds the use cases (`createGateway`, `routeBook`,
  `ticketBook`, `revocations`, `socketWatch`, `appDocumentServer`,
  `sandboxLinkServer`), what forwarding needs (`forwarding.ts`: a bounded body,
  a path kept at its target's origin) and the ports they need (`ports.ts`:
  `SessionApi`, `PassVerifier`, `AppDocuments`, `GrantVerifier`,
  `SandboxLinks`, `LinkGrantVerifier`, `LinkCookies`, `Upstream`, `Clock`,
  `Log`).
- Both use web-standard values alone (`Request`, `Response`, `Headers`, `URL`,
  streams): no package but `@consola/runner-protocol` (MIT, no I/O: the pass's
  and a grant's claims and a host's headers, read as the API and the host read
  them), and in `application` alone `@consola/conversation/mcpApp` by that
  entry point (MIT, no I/O: `mcpAppDocumentResponse`, the answer every server
  of saved app documents gives, so the frame's bootstraps and the policy's
  headers are written once; the boundary test also holds that module to its
  one import, `effect/Predicate`, so the core stays web-standard), no
  `node:` builtin, and no global that reaches the machine, the network or the
  clock (`MACHINE_GLOBALS`: `fetch`, timers, `Date`, `crypto`, `console`,
  `process`…). `@consola/conversation` is a fork that ships its TypeScript, so
  the built gateway (`dist/main.js`) loads `mcpApp.ts` with Node's type
  stripping (on by default in the repository's Node), from the workspace's
  own folder; a deployment that copies packages into `node_modules`, where
  Node strips no types, bundles the gateway instead.
- `src/adapters/api` (the API over an `openapi-fetch` client), `adapters/pass` (jose over
  WebCrypto: passes, app documents' grants and links' grants), `adapters/address` (the address
  tags, WebCrypto), `adapters/cookie` (a link's cookie, WebCrypto) and
  `adapters/upstream` (the hosts and links' ports over `fetch`) use what every web-standard
  runtime has: no `node:` builtin and no Node global.
- `src/adapters/node` is the one place that is Node's: its HTTP server, the
  socket relay over `ws`, and each request's id (`@consola/logging`'s
  `inRequest`).
- The ring: `src/config.ts` (a pure parser of the environment, which may read
  `domain`), `src/compose.ts` (the one place adapters are built: `startGateway`,
  which also runs the sockets' check on a timer, and `gatewaySecrets`) and
  `src/main.ts` (the Node entry: loads `.env`, makes the one logger with
  `createLog`, then starts, and stops on SIGTERM and SIGINT).
- `src/testing/` is the tests' own: a stand-in for a host behind a locked
  sandbox (`fakeHost.ts`), for the API's gateway routes (`fakeApi.ts`, which
  can stop and start again on its port) and passes as the API signs them
  (`passes.ts`). Only a test reaches it; the build leaves it out.
- No file imports another app, or a workspace package but
  `@consola/runner-protocol`, by its entry point alone,
  `@consola/conversation/mcpApp` (above; a test may compare an answer with
  it), `@consola/logging` in `adapters/node`, `compose.ts` and `main.ts`
  alone (so pino and the request's id in `node:async_hooks` stay out of the
  core, which logs through its own `Log` port), and `@consola/logging/testing`
  in tests alone. It is AGPL-3.0-only, Consola's own; jose, ws and Playwright
  (a test's browser) are MIT or Apache-2.0.

To add a layer, add a row to `LAYERS` in `src/boundary.test.ts` first.

## The API's contract

The gateway is a client of the API like the web app, and holds to the root
`AGENTS.md`'s rule for one: `src/adapters/api/apiContract.ts` is the API's
`openapi.json` as types, generated (`pnpm --filter @consola/session-gateway
api:generate`; `apiContract.test.ts` fails while it is stale; Biome and Oxlint
leave it alone), read as a file and never imported, and `sessionApi.ts` calls
the gateway routes only through an `openapi-fetch` client typed by it. The
types do not check what arrives, so every answer is read strictly too. CI
checks the gateway with every change to the API (`ci-scope.mjs`). The gateway
itself serves no API of its own: it relays the host's (t3's contract), and
its own answers are the few fixed ones in `domain/answers.ts`.

## Configuration

`src/config.ts`, every problem named at once, never quoting the secret or
the key:

- `GATEWAY_SECRET`: the API's `GATEWAY_SECRET`, at least 32 printable
  characters with no space. It is also what the address tags' key, and links'
  cookies' key, are derived from (each under its own HKDF `info`).
- `API_URL`: the API's origin (`http://127.0.0.1:3100` in development).
- `SESSION_GATEWAY_URL`: the API's `SESSION_GATEWAY_URL`, whose host after
  `{session}` is the suffix every session's address ends with.
- `PASS_PUBLIC_KEY`: the public half of the API's `PASS_PRIVATE_KEY`, a JSON
  Web Key on one line; one with a private part (`d`) is refused, so the gateway
  never holds what signs a pass. `pnpm --filter @consola/session-gateway
  pass-key:public` prints it from `apps/cloud-api/.env`.
- `APP_DOCUMENTS_URL` (optional): the API's `APP_DOCUMENTS_URL`, whose host
  after `{session}` is the suffix every session's app origin ends with (never
  `SESSION_GATEWAY_URL`'s). In production the app origins belong on a
  registrable domain of their own, as user content is served, so no cookie of
  the web app's domain is ever sent to them; the gateway reads none anyway.
  They need a wildcard DNS name and certificate (`*.apps.<domain>`), and any
  access log in front of them must drop `?grant=` (above).
- `SANDBOX_LINKS_URL` (optional): the API's `SANDBOX_LINKS_URL`, whose
  host after `{link}` is the suffix every link's origin ends with (never the
  sessions' or the app origins'; "How a sandbox link goes").
- `WEB_URL`: the web app's origin (the API's `PUBLIC_URL`), required with
  either of the two above and refused with neither: the one page that may
  frame an app document (`frame-ancestors`), and where a link's visit with no
  cookie is sent to be granted one.
- `FORWARDED_HOST_HEADER` (optional): the name of the header a proxy in front
  always sets to the host the browser asked for, overwriting whatever the
  client sent (`x-consola-host` in Consola's own cloud, where Cloudflare's
  Worker forwards to Cloud Run). A header's name, lowercased, and never `host`.
  With it, the host is read from that header alone ("Which host a request
  names", above); unset, from `Host`. Set it only where nothing but that proxy
  reaches the gateway, since whoever reaches it names the host.
- `PORT` (3200) and `HOST` (`127.0.0.1`): where it listens, for sessions, app
  documents and links alike (`0.0.0.0` in a container and on Cloud Run, which
  sets `PORT`).

## Tests

A test sits beside its module. `src/gateway.test.ts` starts the gateway as
`main.ts` does (`startGateway`), on port 0, between real servers: the stand-in
host behind a locked sandbox and the stand-in API. It checks the descriptor
going through with the sandbox's headers added and the hop's and provider's
taken out; every kind of refused pass reaching nothing; a preflight answered
here; addresses that are no session's, or whose tag the API never made, and a
flood of made-up ones spending no lookup while a real chat starts; ticket
requests limited per person; sessions the API does not know;
the body's cap; the provider's own answers and redirects as the gateway's
`502`; a route held while the API is down; a socket with a ticket, its frames
both ways and the host's close codes; sockets with no valid ticket closed
`4401`; the sockets' check closing a refused pair and keeping its sockets
through an API restart; the frame cap; and a gateway restart, after which the
socket opens again. Its saved app documents, at the session's app origin: served
exactly as `mcpAppDocumentResponse` answers them, with the policy the API
keeps and never one the request names, asked of the API for the grant's
person and never of the host; refused, with the API never asked, for no
grant, a pass, another key's, another session's or document's, an expired or
a future one; served to the person whose socket the session's end closed,
the API asked for them; found at no other address,
path or method, an app origin reaching no host and a session's address
serving no document; 404 once the API says the person no longer sees it, 502
for bytes that are not the entry's, 503 while the API is down, 429 past a
person's bounds. Every test checks that nothing logged names the secret or
the sandbox's credential, through `@consola/logging/testing`'s `memoryLog`
scrubbing `gatewaySecrets` as `main.ts`'s logger does, so the real redaction
runs. Its log: a request's id kept or made, on its answer and every line it
logs and never sent to the host; one access line per request and socket
upgrade naming its origin's kind alone; a host that does not answer logged
with its cause; a config field that looks secret refused unless
`gatewaySecrets` has it; and the sandbox's credential scrubbed once a route
holds it. `application/application.test.ts` shows a host's failure that
quotes the sandbox's credential and a `?grant=` address reaching the log as
`err` with both scrubbed. The rules, the route book, the tickets and the
sockets' check are tested alone (`domain/domain.test.ts`, a grant's judging
included, `application/application.test.ts`), and so are the adapters
(`adapters/adapters.test.ts`: `none` and HMAC passes refused, a grant and a
pass never taken for each other, a private key refused, the API's answers
read strictly; a link's grant verifier, the cookie's key and MAC, and a link's
route asked for its person).

`src/sandboxLinks.test.ts` drives sandbox links the same way, between
a stand-in for a dev server in a locked sandbox, the stand-in API and a
session's host, on a clock of the test's: a first visit with a grant answered
`303` with the gateway's cookie and the same place without the grant, the API
asked for the grant's person and nothing reaching the sandbox; a visit never
sent to another host (`//…`); a grant of another key, session or port, expired,
from the future, of another `typ`, a pass or an app document's grant refused
with no API call; a grant taken by a visit alone; no cookie for a person the
API refuses, 503 while it does not answer; with the cookie, the page reached
with the sandbox's credential and the person's other cookies, never the
gateway's cookie or a proxy's headers, and back with the page's own cookie
alone (the gateway's and a `Domain=` one dropped), no `server` or provider's
headers and no CORS; a form's body, a redirect to the sandbox's own address put
on the link's origin, a `204`; another port's or session's link refusing the
cookie; the cookie shut out and taken away once the API says no (past the held
route), 503 while it does not answer, expired after its hour; 502 when nothing
answers; no cookie sent to the web app's page on a visit, 401 otherwise, a
forged cookie no cookie; each person's bounds; a host under the links' name
that names no link 404, and a socket there refused; and a session's address
never serving a link. Who sent a request: the link's own page, no page and a
visit (a top-level `GET` navigation from anywhere) reach the sandbox; another
session's page posting to the link as the person (a form, a fetch, an image
read by its `Referer`, its frame of the link, `Origin: null`, no referrer at
all), another site and the web app are 403 and reach nothing; a page of the same session on another port reaches
it, by `Origin` or `Referer`; another site's script takes no grant, which stays
good for the visit. A grant opens the link once: the same grant again is 401,
the API not asked. An answer still streaming (a server's events), on timers of
the test's, goes on while the link stays open to its person and is cut off once
the API says no more; an answer that ends by itself is no longer watched.
`domain/sandboxLinks.test.ts` holds the rules alone (`mayReachLink`, a cookie
with no name dropped); `config.test.ts` refuses a links host under or above the
sessions' or app origins', or holding the web app's.

`src/appDocumentFrame.test.ts` loads a saved document in a real browser
(Playwright's Chromium; `pnpm --filter @consola/session-gateway setup:browser`
installs it, as CI's package job does): framed by a stand-in for the web app
as `conversation-ui`'s frame does (`MCP_APP_FRAME_SANDBOX`), from the gateway's
app origin, the document reads none of the page's cookies (its HttpOnly
session cookie is not even sent) or storage, nor its own origin's (opaque),
and its `fetch` of the web app, with `credentials: 'include'`, never leaves
the frame; a tool that declares the web app's own origin a connect domain
reaches it with neither of its cookies, and reads nothing of the answer (no
CORS); opened on its own it is still sandboxed; and a page of any other
origin than `WEB_URL` cannot frame it (`frame-ancestors`).

`src/forwardedHost.test.ts` starts it behind a proxy that names the host
(`FORWARDED_HOST_HEADER`), with `Host` a run.app name: a request and a
socket's upgrade routed by the header, which never reaches the host, nor
does anything the edge or Cloud Run added (`sandboxLinks.test.ts` holds the
same for a link's page); one
without it refused as naming no session, even when `Host` names one, but for
the health check; a header that is no host 400; and, unset, `Host` routing as
before, the header naming nothing.

`packages/cloud-session-e2e` runs a session end to end through this gateway,
against the built cloud app and a runner on local sandboxes, with
`@consola/conversation-client` connecting as a page does.
