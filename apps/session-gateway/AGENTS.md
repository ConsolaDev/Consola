# AGENTS.md

This file guides coding agents working in `apps/session-gateway`
(`@consola/session-gateway`), Consola Cloud's session gateway. `CLAUDE.md`
imports it with `@AGENTS.md`, so Claude Code reads it too. The repository's
guide is the root `AGENTS.md`, and setup is in `README.md`. Paths below are
relative to `apps/session-gateway`.

## What it is

A cloud session's chat reaches its host, in a sandbox, only through this
gateway (Linear: "10.5 A session gateway: sandboxes stay private, the browser
reaches the host through Consola", https://linear.app/consola/issue/CON-105).
So a sandbox's ports stay locked (E2B asks every request for the sandbox's
traffic token, which a browser's WebSocket cannot send), the host faces no
one but the gateway, the browser never sees a sandbox's address, and there is
one place that checks, limits and cuts a chat's connections.

It is deployed apart from the API (`apps/cloud-api`), which deploys many times
a day: whatever holds the open chats must be what changes least. So the
gateway knows no workspaces, factories or Slack, has no database, and asks the
API only three things (`apps/cloud-api/AGENTS.md`, "The session gateway"), with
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
  (`GET /api/gateway/sessions/{id}/app-documents/{attachmentId}`, 42.46,
  CON-214): the copy the runner carried out of the sandbox with the session's
  record, which the API checked as it sealed it. `createAppDocuments`
  (`adapters/api/sessionApi.ts`, the `AppDocuments` port) reads the answer up
  to six times the largest document a record keeps (its JSON escapes at their
  worst), reads its entry as the record's frame reads one, and checks its text
  against the entry before it hands it on (`domain/appDocuments.ts`'s
  `appDocumentMismatch`: its UTF-8's length, and its SHA-256 with WebCrypto):
  a document that is not the one its entry names is `refused`, never served.
  Serving it, on an origin of its own and with `mcpAppDocumentResponse`, is
  42.45's (CON-213), which wires the port into the gateway.

It never tells the browser anything of the API or the sandbox, and it relays
bytes: an open chat depends on the gateway and the host alone.

## How a request goes

Each running session is reached at an address of its own,
`SESSION_GATEWAY_URL` with the session's id and its address tag as the first
label of its host (`https://<session id>-<tag>.sessions.<domain>`;
`http://<id>-<tag>.sessions.localhost:3200` in development, which browsers
send to loopback with no DNS). The chat keeps only an address's origin, so the
host name is what names the session (`domain/sessionHost.ts`).

**The address tag** is the API's signature of the session's id: the first 80
bits, in hex (`ADDRESS_TAG_LENGTH`, 20 characters), of the HMAC-SHA256 of the
id under a key both derive from `GATEWAY_SECRET` (HKDF-SHA256, no salt,
`consola session gateway address v1`, 32 bytes; the API's `gatewayAddresses`,
the gateway's `adapters/address`, WebCrypto, compared in constant time). Why:
t3's client reads the descriptor first, with no token
(`client-runtime`'s `authorizeBearer` → `verifyDirectEndpoint`), so the first
request for a session the gateway holds no route for has no pass to prove
anything. Without a tag, anyone could spend the gateway's lookups, and the
API's time, by naming made-up sessions, and every new chat would wait. With
it, an address nobody was given is refused offline, before anything else,
whatever it carries, and no lookup is ever made for it. The session's id is
42 characters at most, so the label stays a host's (63).

In order (`application/gateway.ts`):

1. **The address.** A host name that is no session's address, or whose tag
   is not the API's, is 404, and nothing is asked of anyone.
2. **A preflight** (`OPTIONS`) is answered by the gateway, with what the host
   allows (t3's browser API CORS: any origin, no cookies), and never forwarded.
3. **The pass.** Every request but the descriptor
   (`GET /.well-known/t3/environment`) needs `Authorization: Bearer <pass>`,
   as the host does (`packages/host/src/adapters/hostHttp.ts`). The gateway
   checks it itself, offline, before anything reaches the host: its
   signature with the API's public key (`PASS_PUBLIC_KEY`, EdDSA alone,
   `adapters/pass`), its `typ` and claims by the protocol's reader, and the
   host's rules (`domain/pass.ts`: the pass's `sid` must be the address's
   session, `exp <= now` is expired, 60 s of skew for `iat` only), and that
   the API has not refused its person for the session since (`revocations`).
   A refusal is t3's `401` `EnvironmentAuthInvalidError`, exactly as the host
   words it (`missing_credential`, else `invalid_credential`), so t3's
   unchanged client stops on it and the chat asks the API for a new pass. The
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
   cookie, a proxy's or the browser's `accept-encoding` (the gateway asks for
   the body as it is). Back, the answer streams with no hop's headers,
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
ticket is required.`), as the host closes one, and t3's client asks for a new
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
- **Stopping** the gateway closes every socket with 1001, and t3's client opens
  it again (its supervisor retries with growing delays), through the gateway
  once it is back.

## What is never logged or forwarded

The gateway's secret goes only to the API, in a header, with redirects
refused. A pass goes only to the session's host, in the header it came in. A
sandbox's headers go only to its host, never to the browser. None of them, nor
a ticket, is ever logged: a line names a session's id and what became of it
(`Log`), and an error's name, never its message.

## The rings

Imports point inward only, and `src/boundary.test.ts` fails on any that does
not. The core runs on any runtime that speaks web-standard `Request` and
`Response`, so a Cloudflare Worker adapter can come later with no change to
it.

- `src/domain/` holds the rules and the values they speak of: which session an
  address names, what a request needs, the pass's rules, which headers cross,
  the gateway's own answers and its bounds (`limits.ts`).
- `src/application/` holds the use cases (`createGateway`, `routeBook`,
  `ticketBook`, `revocations`, `socketWatch`) and the ports they need
  (`ports.ts`: `SessionApi`, `PassVerifier`, `Upstream`, `Clock`, `Log`).
- Both use web-standard values alone (`Request`, `Response`, `Headers`, `URL`,
  streams): no package but `@consola/runner-protocol` (MIT, no I/O: the pass's
  claims and a host's headers, read as the API and the host read them), no
  `node:` builtin, and no global that reaches the machine, the network or the
  clock (`MACHINE_GLOBALS`: `fetch`, timers, `Date`, `crypto`, `console`,
  `process`…).
- `src/adapters/api` (the API over an `openapi-fetch` client), `adapters/pass` (jose over
  WebCrypto), `adapters/address` (the address tags, WebCrypto) and
  `adapters/upstream` (the hosts over `fetch`) use what every web-standard
  runtime has: no `node:` builtin and no Node global.
- `src/adapters/node` is the one place that is Node's: its HTTP server and the
  socket relay over `ws`.
- The ring: `src/config.ts` (a pure parser of the environment, which may read
  `domain`), `src/compose.ts` (the one place adapters are built: `startGateway`,
  which also runs the sockets' check on a timer) and `src/main.ts` (the Node
  entry: loads `.env`, then starts, and stops on SIGTERM and SIGINT).
- `src/testing/` is the tests' own: a stand-in for a host behind a locked
  sandbox (`fakeHost.ts`), for the API's gateway routes (`fakeApi.ts`, which
  can stop and start again on its port) and passes as the API signs them
  (`passes.ts`). Only a test reaches it; the build leaves it out.
- No file imports another app, or a workspace package but
  `@consola/runner-protocol`, by its entry point alone. It is AGPL-3.0-only,
  Consola's own; jose and ws are MIT.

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
  characters with no space. It is also what the address tags' key is derived
  from.
- `API_URL`: the API's origin (`http://127.0.0.1:3100` in development).
- `SESSION_GATEWAY_URL`: the API's `SESSION_GATEWAY_URL`, whose host after
  `{session}` is the suffix every session's address ends with.
- `PASS_PUBLIC_KEY`: the public half of the API's `PASS_PRIVATE_KEY`, a JSON
  Web Key on one line; one with a private part (`d`) is refused, so the gateway
  never holds what signs a pass. `pnpm --filter @consola/session-gateway
  pass-key:public` prints it from `apps/cloud-api/.env`.
- `PORT` (3200) and `HOST` (`127.0.0.1`): where it listens.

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
socket opens again. Every test checks that nothing logged names the secret or
the sandbox's credential. The rules, the route book, the tickets and the
sockets' check are tested alone (`domain/domain.test.ts`,
`application/application.test.ts`), and so are the adapters
(`adapters/adapters.test.ts`: `none` and HMAC passes refused, a private key
refused, the API's answers read strictly).

`packages/cloud-session-e2e` runs a session end to end through this gateway,
against the built cloud app and a runner on local sandboxes, with
`@consola/conversation-client` connecting as a page does.
