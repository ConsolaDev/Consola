# AGENTS.md

This file guides coding agents working in `apps/relay` (`@consola/relay`),
Consola Cloud's relay. `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`, and setup
is in `README.md`. Paths below are relative to `apps/relay`.

## What it is

A cloud run's agents reach the MCP servers their factory connects only through
the relay ("Cloud · Design: MCP connections for agents in sandboxes", §5.3 and
§5.6,
https://linear.app/consola/document/cloud-design-mcp-connections-for-agents-in-sandboxes-5f3c741fa1cd).
It is the session gateway in the other direction: the gateway carries a
signed-in person's browser in to one known sandbox; the relay carries an
untrusted sandbox out to servers an admin chose. So a connection's credential
never enters a sandbox: the sandbox holds only its run's tokens for the relay, one per agent,
and the relay adds the credential to each call on its way out.

It is an app of its own, deployed apart from the API (`apps/cloud-api`) and
the gateway (`apps/session-gateway`), because it connects to addresses
customers type and parses what those servers send back. A missed guard or a
parser's bug here costs only the calls passing through it then, never the
API's database, keys or tenants.

**Two doors, on two listeners**, each on a host and a port of its own, so the
internal door can stay on loopback while the run door is open to sandboxes,
and a firewall can tell them apart:

- **The run door** (`HOST`, `127.0.0.1`; `RUN_PORT`, 3300), for sandboxes:
  `/mcp/{server}` (Streamable HTTP), with `Authorization: Bearer <run token>`.
  Per MCP session the relay is an MCP server to the agent's CLI and an MCP
  client to the server, never a byte pipe: it lists and admits only the tools
  the run was given, reads only the MCP app documents of those tools ("MCP
  apps"), and reports every call.
- **The internal door** (`INTERNAL_HOST`, `127.0.0.1` even when `HOST` is set;
  `INTERNAL_PORT`, 3301), for the API alone, never exposed to the internet:
  `POST /internal/probe` with
  `Authorization: Bearer <RELAY_SECRET>`, which connects to a server with the
  credential the API sends and answers its tools, and the requests of an MCP
  sign-in (`POST /internal/oauth/{discover,register,exchange,refresh,revoke}`,
  "Signing in"), so the API itself never connects to a customer's address or
  a service's authorization server.

Both doors also answer `GET /healthz`, with no token ("The health check").

What it asks the API, with `RELAY_SECRET` (`apps/cloud-api/AGENTS.md`, "The
relay"): `POST /api/relay/resolve` (what an agent's token reaches on one server,
with which credential, until when) and `POST /api/relay/calls` (the calls it
made, in batches).

`src/compose.ts` builds it and `src/main.ts` starts it (`README.md`); in
development `pnpm dev:cloud:all` starts it beside the API
(`tools/dev-relay.mjs`), when the API's `.env` sets the relay's three
settings.

## The rules

- **No database, no keys at rest.** The relay keeps nothing it is told: a
  credential lives in memory only as long as the answer that carried it (a
  minute at most, the answer's `until`, then let go as it is read or by the
  next sweep, `SWEEP_EVERY_MS`, 30 s) and the agent's session that was
  opened with it, which asks the API again on every list and call, and at
  every sweep once its answer is past keeping; the API's first 404 or 410 for
  its token drops the answer and ends the session. It signs nothing, makes no
  token and holds no key of its own; its one secret is `RELAY_SECRET`, with
  which it compares the API's secret and checks a run token's tag, never
  stored elsewhere.
- **Every connection out goes through the guard** (`adapters/net/guardedFetch.ts`,
  below), from both doors, but one: `adapters/api` calls the API, Consola's
  own, at `API_URL`, with the global `fetch` that `openapi-fetch` uses. What
  `boundary.test.ts` enforces, for every file but tests and `src/testing/`:
  - `node:dns`, `node:net` and `undici` are imported only in `adapters/net`;
    `node:http` only in `adapters/node`, and there by name alone and never
    its client (`request`, `get`, `Agent`, `globalAgent`, `ClientRequest`),
    so for listeners; `node:https`, `node:http2`, `node:tls`, `node:dgram`
    and `node:child_process` nowhere (`NETWORK_BUILTINS`: `node:*` in a
    layer's list allows none of them). `node:crypto` only in
    `adapters/node`, and there only `createHash`, `createHmac` and
    `timingSafeEqual` (`onlyNames`): the relay hashes, checks a token's tag
    and compares, and makes no key or token.
  - No layer refers to a global that connects (`fetch`, `WebSocket`,
    `EventSource`, `XMLHttpRequest`), except `fetch` in `adapters/api`.
    `adapters/net` itself uses undici's own `fetch`, never the global one.

  What it cannot see. Inside a package: the MCP SDK's client transports fall
  back to the global `fetch` when given none, and follow same-origin
  redirects, with the body and headers, so `adapters/mcp` always hands them
  the guard's `fetch` (its own test proves it). And scopes: it reads names,
  so a value holding the guard's `fetch` is named for what it is
  (`guarded`), never `fetch`, or it reads as the global; a type
  (`typeof fetch`) is no use of one. Tests and `src/testing/` (stub servers
  on loopback, over `node:http` and `node:net`) are never built.
- **Logs carry no token, header, address, argument or result** ("Logging"
  below). A line names a server's or a tool's name, an outcome or a count,
  with ids and kinds as fields and a failure's cause as `err`, which the
  logger scrubs of every secret the relay holds.
- **The boundary** (`src/boundary.test.ts`, "The rings" below): no file, a
  test's included, imports another app, a workspace package, `jose`, a
  database client or a sandbox provider's SDK. The one workspace package is
  `@consola/logging`: its entry in the ring and `adapters/node`, its
  `/testing` in tests alone.

## The guard

`guardedFetch({ lookup?, allowLoopback, maxBytes, timeoutMs })` is a `fetch`
over undici, with two `Agent`s of its own (https and http). They are never
closed, so a process makes one guard and hands it to everything that
connects:

- **https only.** `http` goes only to `127.0.0.1`, `::1` or `localhost`, and
  only with `RELAY_ALLOW_LOOPBACK=true` (development and tests). Anything else is
  `Refused('not_https')`.
- **The address checked is the address connected.** A name is resolved by the
  socket's own lookup as each connection is made (`connect.lookup`, the
  system's resolver unless a test gives one), so a name that resolves
  elsewhere between two requests is checked again, and DNS cannot change
  between the check and the connection. An address in the URL is checked
  before the request, since a socket to an address looks nothing up.
- **Every answer must be public**, or none is used: one private address among
  public ones is `Refused('private_address')`. Not public is the desktop's
  block list (`NON_PUBLIC`, copied from `apps/desktop/src/main/providers/workItemAssets.ts`:
  this machine, the private ranges, link-local and the cloud's metadata
  address, CGNAT, multicast, unique-local and the ranges that never route); an
  IPv4-mapped address (`::ffff:0:0/96`) leads where the IPv4 address it
  carries does; NAT64's well-known prefix (`64:ff9b::/96`) and SIIT's
  (`::ffff:0:0:0/96`) are public only when the IPv4 address they carry is;
  and the rest of `64:ff9b::/32` (local-use NAT64, whose prefix length, so
  where it carries an IPv4 address, only its network knows), 6to4
  (`2002::/16`) and Teredo (`2001::/32`, both deprecated), site-local
  (`fec0::/10`), discard (`100::/64`) and `::/96` never are
  (`placeOf`). With `allowLoopback`, loopback passes over
  https too; nothing else private ever does. Over `http`, every answer must be
  loopback.
- **HTTP/1.1 only.** The agents offer no HTTP/2 (undici's `allowH2` is off),
  so no HTTP/2 frame parser faces a server that may be hostile.
- **At most `LIMITS.connectionsPerOrigin` (32) connections to one origin**,
  every session's together; past them a request waits for one, within its
  own time. It bounds what one server can draw out of the relay, whatever
  it makes the relay send, and is set past `callsPerRun` (8), which holds
  every request a run makes to its servers (a call, a list and a session's
  handshake alike, "The run door"), so one run cannot take every connection
  to a server many factories share. A session's `DELETE` takes no slot: one
  is sent only as a session the run had opened ends.
- **No redirect is followed.** Every 3xx is `Refused('redirect')`, its body
  discarded.
- **An answer is read up to `maxBytes`**, counted as it is read (after
  decompression): a `content-length` past it is `Refused('too_large')` at
  once, and a body that passes it fails as it is read.
- **A request lasts at most `timeoutMs`**, from its start to its answer's last
  byte, then `Refused('timeout')`. A stream that must outlive that needs a
  guard of its own.
- **No error carries what a server sent, or the address it was given.** A
  refusal is a `Refused` (`domain/refused.ts`) with its reason and fixed
  words; a caller's own abort stays the caller's; any other failure is a
  `TypeError('fetch failed')` holding only the failure's code
  (`ECONNREFUSED`, `UND_ERR_SOCKET`…), never undici's error, whose parser
  errors hold the bytes the server sent.

The `lookup` option is the tests' seam: whatever it answers is held to the same
rules as the system's resolver, so a test can point a name at a stub on
loopback only where `allowLoopback` would let the relay go there anyway.

## The upstream

`openUpstream(guarded)` (`adapters/mcp/upstream.ts`) is the relay as an MCP
client to a customer's server: the SDK's `Client` over its Streamable HTTP
transport, which is always handed the guard's `fetch`, never left to fall
back on the global one. It gives the use cases an `Upstream`
(`application/ports.ts`): `list`, `call`, `read` (`resources/read`, which
the run door asks only for an MCP app's document) and `close`.

- **No capabilities, no reconnecting.** The client declares none, so a
  server's sampling, elicitation and roots requests are answered "method not
  found" by the SDK; the transport never reconnects (`maxRetries: 0`).
  Requests go by `client.request` with the SDK's result schemas, never its
  helpers.
- **A server is answered little.** The SDK answers each request a server puts
  in an answer (a `ping`, or "method not found") with a POST of its own. At
  most `LIMITS.serverRequests` (8) such replies go to a server over a
  session; the rest are answered by the relay itself, with nothing sent. An
  answer that carries more than that many requests fails its own request,
  `not_mcp`, and is read no further.
- **No standing stream.** The transport would open a GET event stream after
  the handshake, for a server's messages outside any request
  (`notifications/tools/list_changed`). The relay answers that GET itself as
  a server that offers none (405), and never asks the server: the guard's cap
  and time bound a whole answer, which such a stream outlives (it would need
  a guard of its own, with an idle timeout and a cap per message), and what a
  run may call is fixed when it starts, from the checked list, so a changed
  list widens nothing. `list_changed` stays best-effort: a server may still
  send it on the stream of a request's answer. So MCP's resumable streams (a
  server that ends a request's event stream after an event with an id, for
  the client to resume it by a GET with `Last-Event-ID`) cannot work here,
  by design: with no GET and no reconnecting, such an answer ends without
  answering, and fails its request.
- **One parse, one hash.** `list` returns the tools as the SDK's
  `ListToolsResultSchema` read them (it keeps the fields MCP defines and
  drops the rest), and `toolsHash` (`domain/tools.ts`) hashes their
  canonical JSON: the probe's `toolsHash` and the run door's hash of each
  live list are that one function over that one parse, so an unchanged
  server never reads as changed. The hash therefore covers every field the
  SDK keeps (`_meta`, `outputSchema`, `icons`…) and is tied to the SDK's
  version: an upgrade that keeps or drops another field shifts every stored
  hash (each connection then reads as changed until checked again), and a
  server whose `_meta` varies between lists reads as changed each time.
- **The limits are the API's** (`domain/limits.ts`): at most 1000 tools on at
  most as many pages, 2 MiB in all (of their JSON, or of the answers that
  carried them when those held more: what a parse drops was still read), a
  name of 1 to 128 of the letters MCP allows, a title of at most 200
  characters and a description of at most 10 000, no tool nested deeper than
  64 levels, no name twice. A list past one is `too_large`, with words that
  say which, and is neither kept nor passed on: never cut, since what a
  person reviews must be what an agent gets. A list that comes back to a
  cursor it gave is `not_mcp` at once. `domain.test.ts` reads the API's
  numbers from its reader (`relayProbe.ts`), so the two cannot drift.
- **No answer waits out its time.** The SDK reads an event stream apart from
  the request it answers, so one the guard cuts (past its cap or its time),
  one that breaks, ends without the answer, or carries what is not JSON-RPC
  would otherwise leave the request to wait out its time. The relay knows
  each answer's request by its JSON-RPC id and hands the SDK that request's
  error: at once when the answer fails, and one task after it ends or is let
  go (once the SDK has read its last event), as closed.
- **A broken event fails its own request alone.** The SDK says only that an
  event it could not read arrived, not on which stream, so the relay reads
  each event stream's events as the SDK will (`eventChecker`: lines ended by
  CR, LF or both, `data` joined, the SDK's own `JSONRPCMessageSchema`), and
  fails the one request whose answer carried it; the other calls open in the
  session go on. A JSON answer that is not JSON-RPC fails its own send.
- **For the run door**, `call` passes a server's progress on (`onProgress`,
  asked for only when the caller hears it: the SDK puts its own token on the
  call), and the opener hears two events (`UpstreamEvents`): the server
  saying its tools changed (on a request's answer, best-effort), and the
  session ending by itself. A 404 to a request under the session's id is the
  server having ended it: that request, and every one the ending cut off,
  fail `unreachable` ("The server ended the session"), the session is never
  asked again (no `DELETE` either), and the run door ends the agent's session
  too, so its CLI opens another.
- **Its own times.** Connecting (the handshake) takes at most
  `LIMITS.connectMs`, a whole list as long again and an app's document read
  as long, a call `LIMITS.callMs`, and ending a session (`DELETE`)
  `LIMITS.closeMs`; a caller's `signal`
  bounds them further. A handshake that fails after the server issued a
  session ends it too, with a `DELETE` of the relay's own (the SDK's sends
  nothing once its transport is closed).
- **Every failure is an `UpstreamFailed`** (`domain/words.ts`): a kind
  (`unreachable`, `timeout`, `refused`, `not_mcp`, `too_large`,
  `server_error`) and fixed words, never the server's (the SDK's own errors
  quote an HTTP error's body). A `server_error` alone keeps the server's own
  message apart, in `serverSaid`, for the run door to show an agent as the
  server's, cleaned by `serverWords`: one line, no control character, escape
  sequence or reordering mark, no lone surrogate, every value of the
  credential's headers (whole, or as its token) `[redacted]`, cut on whole
  characters. Nothing logs it. The caller's own abort stays the caller's.
  What the SDK cannot read (no JSON, no JSON-RPC, a protocol version it
  lacks) is `not_mcp`; only the relay's own ending of a session explains an
  error as closed, since the SDK ends one itself as a handshake fails.

`probe(open, hash, target, signal)` is the internal door's answer, the
API's `ProbeAnswer`, which its `readProbeAnswer` reads strictly: the tools,
each with `readOnly` (`annotations.readOnlyHint === true`) and every value of
the credential's headers `[redacted]` in every string (`redactedEverywhere`,
as the run door masks a list, so a server that echoes its key never has it
kept beside the sealed one or shown), and `toolsHash`, of the list unmasked;
or `unreachable` (a timeout included), `unauthorized` (a 401: the credential is
taken no more), `refused` (a 403, or an MCP error of the server's), `not_mcp` or
`too_large`, with the relay's words.
It ends the server's session before it answers. Its `signal` is required:
the API waits for an answer only 15 s (`RELAY_PROBE_TIMEOUT_MS`), while
connecting and listing each take up to `LIMITS.connectMs`, so the internal
door bounds the whole probe by `LIMITS.connectMs`. The `Hasher` it takes
(SHA-256, hex) is a port: its adapter is `adapters/node/hasher.ts`.

## The run door

`application/runDoor.ts` is the use case, `adapters/mcp/runServer.ts` the MCP
server an agent's CLI talks to. Per MCP session the relay is a server to the
CLI and a client to the server (`openUpstream`), never a byte pipe. What it
holds to, as Claude's CLI was seen to behave against it in a spike
(`server/discover` first, never a `DELETE`, a 404 answered by a new
session, a 401 marking the server failed):

- **`/mcp/{server}` alone**, a name files give a server
  (`SERVER_NAME_PATTERN`); anything else is a 404. `/healthz` never reaches it:
  it is answered first ("The health check"). The server speaks web-standard
  `Request` and `Response` (the SDK's
  `WebStandardStreamableHTTPServerTransport`, which its Node transport only
  wraps), so the listener carries bytes and nothing more.
- **The agent's token first.** A run has a token for each of its agents that
  names a server, and each reaches its own agent's servers and tools alone.
  `Authorization: Bearer <token>` with a token of
  the shape the API makes (`RUN_TOKEN_PATTERN`: 48 bytes in base64url, 64
  letters) whose tag is the relay's (`TokenCheck`, `runTokenCheck` in
  `adapters/node/hasher.ts`: the last 16 bytes are the first 16 of
  HMAC-SHA256 of the first 32 under `HMAC-SHA256(RELAY_SECRET, "consola relay
  run token v1")`, compared in constant time, as the API's `relayTokenOf`
  makes them), or a bare 401, before anything of the body is read, the cache
  looked in, a slot taken or the API asked: a made-up token costs a hash and
  never reaches the API. (The design says "32 random bytes, base64url"; the
  tag is the controller's addition, 2026-11-29. The two apps' tests share a
  test vector.) A token the API does not know (404) or a run that ended
  (410) is a 401 too. Every 401 is bare: no body, no `WWW-Authenticate`, so
  the CLI marks the server failed and tries no OAuth. An answer given before
  the body arrived ends its connection (`Connection: close`,
  `adapters/node/server.ts`), so a sender cannot hold one open by never
  finishing a body.
- **A session's id, server and token come before its body.** A request under
  a session's id with another token or server is a 404 from its headers
  alone. A body is read counted in bytes as it arrives, up to
  `LIMITS.initializeBytes` (64 KiB) with no session (an `initialize`) and
  `LIMITS.messageBytes` in one: a `Content-Length` past it is a 413 with
  nothing read, and a body with none stops being read the moment it passes it
  (the listener holds its own cap behind it).
- **One JSON-RPC message a request.** A batch (the SDK would take up to
  100 in one POST) is a 400 in words (`RUN_WORDS.oneMessage`) before the SDK
  or the door sees it: MCP dropped batching in 2025-06-18, no CLI sends one,
  and one would let a single POST make a hundred refusals.
- **A session is its token's and its server's.** It is kept by its id, with
  the token's hash and the server's name, and a request under its id with
  another token or on another server is a 404, as an id that never was (the
  SDK checks the id alone). A request before `initialize` (the CLI's
  `server/discover`, which it sends first at a protocol newer than the SDK's)
  is a 400 at once, and the CLI sends `initialize`.
- **`initialize` connects to the server first.** The door resolves the
  token and opens its session with the server before the SDK answers, so a
  server that cannot be reached is a 502 with the door's words (503 while the
  API does not answer), and the CLI marks the server failed in seconds rather
  than seeing it connected with no tools.
- **The tools are the API's.** A list is the server's live list (every page,
  held to the limits), cut to the names the API's resolve gave
  (`onlyGranted`): the relay applies no hint itself. A call to any other tool
  is refused with a JSON-RPC error whose message is `refusalWords(tool)`
  alone (a plain `Error` with a `code`: an `McpError` would put "MCP error
  -32602:" before it), and never sent. The server declares `tools` and
  `resources` (with nothing more), for an MCP app's document alone ("MCP
  apps"); every other method (`resources/subscribe`, `prompts/*`,
  `completion/*`, `logging/setLevel`) is the SDK's "method not found".
- **Every list and call asks the API again**, through the resolve cache
  (`application/resolveCache.ts`): an answer is kept until
  `min(until, now + LIMITS.resolveCacheMs)`, a 404 drops it (for that
  server), a 410 drops every server of the whole run, each of its agents'
  tokens included (it names the run; an API that names none has the run the
  relay knows the token by, kept as long as any answer of that token), an ask that started before
  its run's latest 410 settles as ended and keeps nothing, and while the API
  does not answer a kept answer is served only until its own `until`. So a
  grant taken away stops a run's calls within a minute, and never from a
  stale answer after a 404. A 404 is kept `LIMITS.unknownKeptMs` (5 s, by the
  token's hash and the server, at most `LIMITS.unknownKept`): it only
  refuses. There is no cap on asks across runs: a made-up token never reaches
  the cache (its tag is checked first), and a token's asks are bounded
  (`LIMITS.opensUnresolvedPerToken`, then its run's `LIMITS.sessionsPerRun`),
  so no run's asks hold back another's first open. A 404 or 410 ends the session; so does a
  connection whose address or credential changed, so the CLI's next session
  uses the new one.
- **What a run may use is counted by the run** (`runKey`: the workspace and
  session the API's answer names), never by a token, since a run has several:
  its calls, the requests waiting, its sessions, and the refusals it reports.
  Until the API has answered, the relay does not know the run, so one token may
  have `LIMITS.opensUnresolvedPerToken` (32) opens under way; one more is a 503
  in words, and the API is not asked. The door tells the run server the run
  (`admit`) as soon as it knows it.
- **At most `LIMITS.callsPerRun` requests to the server at once** for a
  run, every agent's token and every session of it together, a list and a session's handshake (the
  connect an `initialize` makes) each counted as a call, and **one list at a
  time in a session**: lists asked while one is open share its answer and its
  hash, so an agent cannot fill the guard's connections to a server every run
  shares (`LIMITS.connectionsPerOrigin`). An `initialize` and a list wait for
  one of the run's slots, `LIMITS.connectMs` at most, in the order they came,
  whichever of the run's agents asked, since Claude's CLI marks a server failed for its whole session when its
  connect or its first list is refused; a slot given back goes to the first
  of them. One that finds none in time is refused as before: an `initialize`
  a 503 in words ("Try again shortly") that reaches no server, a list in
  words (`RUN_WORDS.tooManyCalls`). A call and an app's document read never
  wait: each is refused at once, and the agent hears it and goes on. At most
  `LIMITS.sessionsPerRun` of a run's requests wait, which is what its
  sessions can ask (an `initialize` holds one of their places, and a session
  waits for one list at a time); past them one is refused at once. One given
  up (its agent gone, its session closed, the run server closing, which stops
  every `initialize` in the door) leaves its place at once, and no slot freed
  after is handed to it. A shared list takes no one asker's stop, and is
  bounded by its own time. **Whatever holds its slot asks the API again** before
  it reaches the server: an open, a list, a call and a document's read all go
  through one helper (`inSlot`: take a slot, ask, then act on that answer), so a
  run that ended, or lost its grant, while it waited reaches nothing, a list is
  cut to the tools the run has then, and a tool taken away is not called. And
  **`LIMITS.sessionsPerRun` sessions**, all the run's agents together: an
  `initialize` holds its run's slot from the moment the run is known, so
  initializes that come together cannot each find room; past the most, the run's least recently used idle
  session is ended, and with none idle the new one is refused in words.
- **The credential never reaches the agent.** In everything passed on
  (definitions, results, progress, a server's own words), every value of the
  credential's headers, whole or as its token after a scheme, is
  `[redacted]`, in every string, keys included (`redactedEverywhere`). The
  live hash is of the list as the server gave it.
- **A server's progress** on a call goes to the CLI with the CLI's own
  progress token, on that call's stream; **its "tools changed"** sends the
  CLI `notifications/tools/list_changed` on its standing stream, and the CLI
  lists again. The relay does not list on hearing it (the brief's "re-lists
  and sends"): the CLI's own list does, and moves the live hash, and the
  notice is best-effort anyway (the server can send it only on a request's
  answer). A server's own requests (sampling, elicitation, roots) are the
  upstream's to refuse: its client declares no capabilities.
- **A service account's token refused as a session opens** (a 401) is said to
  the API, which says whose the credential is (the resolve's `auth`). The
  next resolve names it by the hash of its headers, never the credential, and
  asks the API whatever is kept. The session then opens with what the API
  answers, if it is another. At most `CREDENTIALS_TRIED` (3) are tried: the one
  kept, the one the API has by now, and the one it gets once that is refused. A
  401 in an open session closes it (below), so the CLI's next session opens that
  way. A key's or a person's token is renewed by no run: a 401 is that one
  request's error, the session goes on, and nothing is said to the API. A
  server that takes a bad token as it connects and refuses it only later waits
  for the token's end or a person's Check.
- **A session that closes cuts off nothing.** A service account's token refused
  in it, or a connection whose address or credential changed, has it take no new
  request (its next is a 404, and the CLI opens another) but
  `notifications/cancelled`, which stops a call still open, and end its server's
  session once the calls open in it have ended, each within `LIMITS.callMs`: a
  write cut off is one nobody knows the end of. Access taken away (a 404 or a
  410, the sweep's recheck included) ends it at once, as does the relay
  stopping.
- **Sessions end**, since the CLI never sends `DELETE`: one with no request
  open (its standing GET aside) for `LIMITS.idleSessionMs` is ended by the
  sweep (`compose.ts`, every 30 s), which also has the door ask the API again
  for the others once their answer is past keeping. A session the door ended
  closes once the answer that found it out is sent, so the CLI's next request
  is a 404 and it opens another. Closing a session ends its server's
  (`DELETE`, within `LIMITS.closeMs`); stopping the relay closes them all, and
  waits for it.
- **Every list, call and read is reported** (`application/reporter.ts`, to
  `POST /api/relay/calls`): its outcome (an upstream failure's by
  `OUTCOME_OF`; a refusal's code; a call the agent stopped is `refused`,
  `cancelled`), duration and size, a list with `tool: null` and the hash of
  the list it read (dated by its start, so a call made after a Check never
  brings back a list read before it), a call with its tool named as MCP
  allows or null and no hash, and an app's document read with `tool: null`
  and no hash (the API's `mcp_call` has no column for what a request read,
  so there a read and a failed list look alike). Every
  `LIMITS.reportEveryMs` or `LIMITS.reportBatch`; a report the API did not
  take is kept and sent again (at most 1000 kept, the oldest dropped by
  count), one it refused as a whole (400) dropped by count. Refusals come at
  the agent's rate, so a run (its session, all its tokens together) reports at most
  `LIMITS.refusedReportsPerRun` (20) of them in `LIMITS.reportEveryMs`; the
  rest are left out and said in one log line, by number alone, and never push
  another run's calls out of the reports every run shares.

## MCP apps

A tool can draw its own interface in the conversation (the MCP Apps
extension, SEP-1865): its `_meta.ui.resourceUri` names a `ui://` document,
which the session's host reads through the agent's CLI's own MCP connection
(Claude's `mcp_read_resource`, `packages/harness-claude/AGENTS.md`, "MCP
apps") and saves, and the app calls tools back through the same connection
(the CLI's `mcp_call`). In a cloud run that connection is the run door's, so
an app reaches its server only as its agent does ("Cloud · Research: MCP
connections for agents in sandboxes", principle 13):

- **A granted tool's app passes as the server wrote it.** A list passes each
  definition whole, `_meta` included, so the CLI sees a tool's
  `_meta.ui.resourceUri`. `appOf` (`domain/tools.ts`) reads it as
  `@consola/conversation`'s `mcpAppToolResourceUri` does: the extension's
  key or the deprecated flat `ui/resourceUri`, a `ui://` address of at most
  `APP_DOCUMENT_URI_CHARS`.
- **The one read is a granted tool's document.** `resources/read` is admitted
  only for a `ui://` address that a tool of the session's last list names,
  among those the API gives the run now. It goes to the server the session
  reaches, never another address, through the guard and held to its cap
  (`LIMITS.messageBytes`: a document past about 4 MiB fails, and the tool
  stays a plain row), within `LIMITS.connectMs`, in one of the run's
  `LIMITS.callsPerRun` slots, with the credential masked in what comes back,
  and reported. Any other address (another document of the server, the
  document of a tool the run was not given, anything not `ui://`) is refused
  in words (`RUN_WORDS.notAnAppDocument`) and never sent. The door lists no
  resource and no template (`resources/list` and `resources/templates/list`
  answer empty, asking the server nothing): an agent's CLI learns its tools'
  documents from the tools.
- **An app's calls are the agent's.** The relay cannot tell them apart: both
  are `tools/call` on the CLI's one session, and anything in the sandbox
  could claim either. So an app's call is held to the run's grant as the
  agent's own is: the API's tools (a write only where the file names it and
  the grant is `write`), refused in words otherwise, and reported as a call
  of its tool. Asking the person before a write is the host's (the CLI's
  `mcp_call` can check permissions); the relay knows no person.
- **A tool only an app may call is refused.** `appOf`'s `appOnly`: its
  `_meta.ui.visibility` is declared and does not name `"model"` (`["app"]`,
  `[]` or any other value). Whether a grant reaches those is the research's
  open question, which no design has answered yet, so none does: such a tool
  is left out of every list, though the API names it, and a call to it is
  refused in words (`RUN_WORDS.appOnly`, code `app_only`), never sent. The
  host's own check (`McpAppRequests`, which refuses a tool hidden from the
  app) then finds it in no list.
- **The session's last list decides both.** The door keeps, per session,
  which granted tools are only an app's and which documents the others name,
  from its last list. A session that has not listed lists first (a shared
  list, reported and waiting for a slot as any), so a client that calls or
  reads before it lists is
  held to the same rule. A CLI lists as it connects, so this costs nothing in
  practice.

Not done here, and why:

- **A document is not pinned by hash** with the tool definitions. Pinning is
  not built for definitions either (the design's non-goals), and the
  document's pinning waits for it. The probe's `toolsHash`
  covers a tool's `_meta`, so a changed `resourceUri` or `visibility` reads
  as a changed tool, but the document's bytes are not hashed.
- **A call is not logged with the app as its caller.** The owner dropped this
  on 2026-11-29: the relay cannot verify who made a call, and a label the
  sandbox sets itself would mislead.
- **A read and a failed list look alike in `mcp_call`**: both are
  `tool: null` with no hash. Nothing reads `mcp_call` yet. A view of a run's
  calls will need a `kind` column (and the field in `RelayCall`) to tell
  them apart.

## Signing in

An owner or admin may connect a server by signing in to it (the API's
`AGENTS.md`, "Signing in to an MCP server"). The API keeps the state, PKCE's
verifier and the tokens, sealed; the relay makes every request of it, through
the guard, so the API never connects to a server or its authorization server.
The rules are `domain/oauth.ts`, the requests `application/oauth.ts`, as MCP's
authorization spec (revision 2026-07-28) says, with RFC 9728, 8414, 7591,
8707 and 9207. Each route answers a small shape of its own, never a server's
body, an error's description or any text a server chose but the addresses,
ids, scopes and tokens named, and nothing of it logs.

- **`discover` `{ url }`**: one `POST` of MCP's `initialize` with no
  credential, whose 401 is what a protected server answers (anything else is
  `no_sign_in`); its `WWW-Authenticate` Bearer challenge's `resource_metadata`
  (`bearerChallenge`: only the Bearer challenge's parameters, nothing inside a
  quoted value), else RFC 9728's well-known addresses, path first; then the
  metadata of the first of at most three authorization servers it lists that
  can be read, at RFC 8414's and OpenID Connect's addresses in MCP's order.
  Checked: the `resource` the server names covers its address (the same
  origin, the address or a parent path of it, `resourceCovers`), so a token is
  never asked for another server; the issuer's metadata names the very issuer
  asked (mix-up); it offers the authorization code and says it takes PKCE's
  S256 (`no_pkce` otherwise); every endpoint is https (or loopback with
  `RELAY_ALLOW_LOOPBACK`); the sign-in page is at a host name, not an
  address, and every address that name resolves to is public (`publicHost`,
  the guard's own rules: the relay never connects to that page, a person's
  browser does); and an issuer that does not promise `iss` (RFC 9207) has its
  sign-in page on its own origin, a rule stricter than MCP's, against mix-up.
  The scope asked for is the challenge's, else the server's `scopes_supported`,
  with `offline_access` beside it when the issuer lists it. The answer is the
  offer (`SignInOffer`) or `none` with a reason (`NO_SIGN_IN_REASONS`).
- **`options` `{ url }`**: `discover`'s answer, and whether the server takes a
  service account's client id and secret, from one reading: `{ kind: 'options',
  signIn, clientCredentials }`. The first authorization server that keeps every
  rule is taken: its metadata names the very issuer asked, lists
  `client_credentials`, has a token address that is https, at a name and public,
  and takes a secret in one of the two ways Consola sends one (the first it lists
  of `client_secret_basic` and `client_secret_post`; none listed is Basic). No
  PKCE, code or sign-in page is needed. A revocation address on another host is
  left out. Otherwise `none`, with a reason (`NO_CLIENT_CREDENTIALS_REASONS`).
- **`client-credentials`**: a client id and secret swapped for a token at the
  address the API kept, for the resource, with the scopes a person named or
  none. A refresh token that comes with it is dropped. Asked once, answered as
  `exchange` is.
- **`register`**: dynamic client registration (RFC 7591), the API's last
  resort, for the app's callback alone, `application_type` `web` (`native`
  for an `http` loopback callback in development); the client it answers, or
  `refused` with an OAuth error's code (never the server's words), or
  `unavailable`.
- **`exchange` and `refresh`**: the code with PKCE's verifier, the redirect
  URI and the resource; a refresh token for the same resource. The client
  says who it is as its method says (RFC 6749 §2.3.1: Basic with both parts
  form-encoded, or in the form, or its id alone); the form names it
  (`client_id`) whichever it is, since servers on MCP's Python SDK refuse a
  client in Basic whose form does not. The answer is a Bearer
  access token a header can carry, its lifetime and a refresh token
  (`readTokens`), or `refused` (a status in the 400s, or an answer that is
  none) or `unavailable` (no answer, a 408, 425, 429 or 5xx). A 401 that names
  no error is `invalid_client`, as RFC 6749 says a 401 is. Any other text in
  `error` that OAuth does not name, whatever the status (some services answer
  a 200 with `bad_refresh_token`), is `other_error`: a refusal. An answer with
  no `error` is `other`: a page in the way (HTML, a bare 403 or 404), which
  says nothing of the credentials. Asked once: never repeated, since a refresh
  token may rotate.
- **`revoke`**: RFC 7009, `revoked` on a 2xx, `not_revoked` otherwise.
- **The guard, a sign-in's size and time.** Every request goes through the
  relay's one guard (`adapters/net/oauthHttp.ts`: https, public addresses, no
  redirect), held to `LIMITS.oauthBytes` (64 KiB) of answer and
  `LIMITS.oauthRequestMs` (8 s) for a discovery's read, `LIMITS.oauthOnceMs`
  (18 s) for a request asked only once, and the internal door bounds a whole ask
  by `LIMITS.oauthMs` (20 s), within the API's wait (25 s). A discovery's
  reads (`repeatable`: the handshake with no credential, and each metadata
  document) are asked a second time, once, beside a first that has not
  answered in `LIMITS.oauthAskAgainMs` (2.5 s) or reached nothing, and
  whichever answers is taken; a registration, a code, a refresh and a
  revocation are asked once, always. A redirect, a
  private address, `http` and an answer past its size are refused before or as
  they are read, and said only as a reason.
- **Bodies read exactly** (`readDiscoverInput` and the others in
  `application/oauth.ts`): the fields named, each a text of the letters and
  length it may have (a verifier as PKCE allows, a token as a header can
  carry), or a 400.
- **Tests**: `domain/oauth.test.ts` (every rule), `application/oauth.test.ts`
  (each request with a fake for every port: mix-up, a resource for another
  server, an unsafe sign-in page, a metadata address off https, the guard's
  refusals), `adapters/net/oauthHttp.test.ts` (through the real guard on
  loopback: a private address, the metadata address, `http`, a redirect, an
  answer past its size, a timeout, a host that resolves private),
  `adapters/node/node.test.ts` (the door's routes) and `relay.test.ts` (the
  whole, against `testing/stubAuthServer.ts`, a stub MCP server and its
  authorization server on loopback).

## The internal door

`adapters/node/internalDoor.ts`, on its own listener (`INTERNAL_HOST`, loopback
unless set, and `INTERNAL_PORT`), for the API alone:
`POST /internal/probe` with `Authorization: Bearer <RELAY_SECRET>`, compared
as two SHA-256 digests in constant time (`bearerCheck`) before the body is
read, and exactly `{ url, headers }` (an address of at most 2048 characters,
a credential's headers: `isCredentialHeaders`). It answers 200 with `probe`'s
answer, which the API's `readProbeAnswer` reads strictly, within
`LIMITS.connectMs` whatever the server does, never cached. Beside it, the
sign-in's seven routes (above, "Signing in"), behind the same secret, each
body read exactly, answered 200 within `LIMITS.oauthMs`; a use case that
throws is a 500 whose log line names the route and the error's kind alone.
Only the run door is routed by the development tunnel.

## The health check

`GET /healthz`, for load-balancer and kubelet probes, is one handler in front
of both doors (`withHealth` in `adapters/node/health.ts`, put there by
`compose.ts`), so the doors cannot answer it differently. It takes no token,
reads no body, calls nothing and logs nothing. Every answer is JSON with
`Cache-Control: no-store`:

- **200 `{"ok":true}`** while the relay runs.
- **503 `{"ok":false}`** once it is stopping, on both doors. `close` turns the
  503 on first, then ends the sessions while the doors still listen, then stops
  the doors.
- **405 `{"error":"method_not_allowed"}`**, with `Allow: GET`, for any other
  method.

Every other path (`/healthz/more` too) is the door's.

## Logging

The relay logs through `@consola/logging`
(`packages/logging/AGENTS.md`): one JSON line per event on stdout, with its level, the request's
id and the active span's ids. The use cases keep their own port, `Log` in
`application/ports.ts` (`debug`, `info`, `warn`, `error`, `child`), and never
import the logger. `main.ts` makes the one logger,
`createLog({ service: 'relay', secrets })`, and hands it in.

- **Levels.** `info` is what went as intended: the relay started, a session
  ended (idle, or its run opened more), the API takes reports again, a
  request's access line. `warn` is trouble handled: a refused session, the
  API not answering or answering a status, calls kept or dropped by count.
  `error` is a caught exception or two apps that disagree: a door that
  failed a request (a 500), a probe or a sweep that threw, the API's 401
  (the secrets differ), an answer that is no resolve, a report refused as a
  whole, and a start that failed. A session that failed to open is `warn`
  when the agent hung up, else `error`.
- **A failure's cause is logged whole, as `err`**, its stack and causes
  included, wherever a caught error is in scope. It can quote what a server
  sent, an address or a credential: the logger scrubs it, never the caller.
- **The secrets are `relaySecrets`** (`compose.ts`), read for every line:
  `RELAY_SECRET`, and each run token and connection credential (whole, and
  its token after a scheme: `secretsIn`) for as long as the relay holds it,
  read from where it is kept. Each holder says what it holds (`Holder`,
  `held()`): the resolve cache (every answer kept, every ask under way and
  every token ended a short while ago), the run door (each session, from
  the moment it connects to its close, and an open that fails in a way the
  opener does not name until the door has logged it) and the internal door
  (each probe, from its body read to its answer, the failure's line
  included).
  `startRelay` adds them before a door listens. `config.test.ts` fails when
  the configuration gains a field whose name looks secret that the list
  lacks.
- **Every request has an id.** `adapters/node/server.ts` takes a caller's
  plain `x-request-id` or makes one (`requestIdFrom`), sets it on every
  answer, a 413, a 400 and a 500 included, and runs the request inside
  `inRequest`. Once its answer has gone it logs one access line, `{ door,
  method, route, status, ms }`: the door is `run` or `internal`, and the
  route a door's template (`/mcp/{server}`, `/internal/probe`) or `unknown`,
  never the path, its query or a header. A caller that hung up before any
  answer is logged with `aborted: true` and no status, since none was sent.
  The health check is not logged. An
  agent's id is never sent on to an MCP server.
- **Never logged**: a token, a header, a body, an address, a tool's
  arguments or result, a server's own words (`serverSaid`), and a session's
  `mcp-session-id`, a prefix of it included.

## The rings

Imports point inward only, and `src/boundary.test.ts` fails on any that does
not. Each adapter holds one thing the relay speaks to, with the one library
that speaks it:

- `src/domain/` holds the rules and the values they speak of (`refused.ts`:
  why the guard refuses a connection; `limits.ts`, `tools.ts`, `words.ts`
  and `calls.ts`: the numbers, a server's tools, what the relay says and how
  a run's calls are held and recorded; `oauth.ts`: a sign-in's rules; `doors.ts`:
  how the doors' addresses are written, and the error of one that cannot listen),
  and `src/application/` the use cases and their ports (`ports.ts`, `probe.ts`,
  `runDoor.ts`, `resolveCache.ts`, `reporter.ts`, `oauth.ts`). Both are pure: no package, no `node:` builtin, and no
  global that reaches the machine, the network or the clock
  (`MACHINE_GLOBALS`: `fetch`, timers, `Date`, `crypto`, `console`,
  `process`…); the time and the timers are a port (`Clock`).
- `src/adapters/api` is the API (`relayApi.ts`), over `openapi-fetch` alone,
  which calls it with the global `fetch`: the one connection out that is not
  the guard's.
- `src/adapters/net` is every connection out: `node:dns`, `node:net` and
  `undici`, and only there: the guard, a sign-in's requests over it
  (`oauthHttp.ts`), and whether a host is public (`publicHost`, the guard's
  rules for a sign-in page the relay never connects to).
- `src/adapters/mcp` is MCP, both ways, over `@modelcontextprotocol/sdk`
  alone (`upstream.ts`, `runServer.ts`): it is handed the guard's `fetch`,
  never builds one.
- `src/adapters/node` is the listeners, the health check and the internal door
  (`server.ts`, `health.ts`, `internalDoor.ts`), over `node:http`'s server
  alone, with `@consola/logging` for each request's id, and the hash and the
  comparison of the secret and a run token's tag (`hasher.ts`), over
  `node:crypto`'s `createHash`, `createHmac` and `timingSafeEqual` alone.
- No adapter reads the environment: `src/config.ts` is a pure parser of it,
  `src/compose.ts` the one place adapters are built, and `src/main.ts` the
  Node entry, the one file that reads `process.env` and the one that makes
  the logger.
- `src/testing/` is the tests' own (stub servers on loopback, over
  `node:http` and `node:net`: `stubMcpServer.ts`, the SDK's `McpServer` with
  a fixed set of tools, set by its options alone; `fakeApi.ts`, the API's
  relay routes, holding a report to the API's reader; `fakeClock.ts`, a
  clock a test moves); only a test reaches it, and the build leaves it out.
- AGPL-3.0-only, Consola's own; the MCP SDK, undici and openapi-fetch are MIT.

Every layer has its files, and the test fails for a layer with none. To add
a layer, add a row to `LAYERS` in `src/boundary.test.ts` first.

## The API's contract

The relay is a client of the API like the web app and the gateway, and holds
to the root `AGENTS.md`'s rule for one: `src/adapters/api/apiContract.ts` is
the API's `openapi.json` as types, generated
(`pnpm --filter @consola/relay api:generate`; `apiContract.test.ts` fails
while it is stale; Biome and Oxlint leave it alone), read as a file and never
imported, and the relay calls the relay routes only through an
`openapi-fetch` client typed by it. The types do not check what arrives, so
every answer is read strictly too. CI checks the relay with every change to
the API (`ci-scope.mjs`).

## Configuration

`src/config.ts`, every problem named at once, never quoting the secret:

- `RELAY_SECRET`: the API's `RELAY_SECRET`, at least 32 printable characters
  with no space. It is the root of every run token's tag (`runTokenCheck`), so
  changing it refuses every live run's token at once: the relay and the API
  change it together, and live sessions lose their servers.
- `API_URL`: the API's origin (`http://127.0.0.1:3100` in development).
- `HOST` (`127.0.0.1`) and `RUN_PORT` (3300): where the run door listens, for
  sandboxes.
- `INTERNAL_HOST` (`127.0.0.1`, even when `HOST` is set) and `INTERNAL_PORT`
  (3301, never the run door's): where the internal door listens, for the API
  alone. Loopback keeps it off every network but this machine's, so opening
  the run door to sandboxes never opens it too; a deployment whose API runs on
  another machine names the address the API reaches it on, which a firewall
  keeps from the internet.
- Each host is an address or a name (`127.0.0.1`, `::1`, `0.0.0.0`), with no
  scheme, port or path; whether the machine has it is found as the door
  listens, and a door that cannot listen stops the relay from starting.
- `RELAY_ALLOW_LOOPBACK`: `true` or `false`, as the API's own: `true` lets a
  connection out go to this machine's loopback (development and tests, against
  a stub server); `false` or unset, never. Any other value refuses to start.

As it starts, the relay logs the address each door really listens on (for
`HOST=localhost`, `127.0.0.1` or `[::1]`), at `info`. A configuration it
cannot read is logged as its problems, each by its name, none quoting the
secret. A start that fails is logged at `error` with its cause as `err`,
scrubbed of `RELAY_SECRET`: a door that cannot listen is a `CannotListen`,
whose message names the door, its host and port and the failure's code,
nothing else of the configuration. Either way it exits.

## Before deploying

Nothing deploys the relay yet. The two doors listen on separate hosts (`HOST`
for the run door; `INTERNAL_HOST` for the internal door, `127.0.0.1` unless
set, whatever `HOST` says). When deploying with `INTERNAL_HOST` set to a
non-loopback interface (such as `0.0.0.0` behind an internal ClusterIP
Service), keep `INTERNAL_PORT` unreachable from the internet via network policy
/ firewall so only the API can reach it.

**In Kubernetes, probe only the run door.** Both doors answer `GET /healthz`
("The health check"), but Kubernetes probes the pod's own IP. `INTERNAL_HOST`
defaults to `127.0.0.1`, which a probe of the pod's IP never reaches, so a
probe of the internal door would always fail. Probe it only when
`INTERNAL_HOST` is set to an address outside loopback. The run door needs
`HOST=0.0.0.0` (or the pod's IP) for the same reason. Probing one door is
enough: they are one process, and both answer 503 once it is stopping.

Deploy the relay first, then the API, then the web app: an older relay refuses
every resolve that holds a field it does not know (`auth`), so an API deployed
first would cut every run off from its servers.

Between the two, a newer relay works with an older API. It reads a resolve with
no `auth` as a key's, so it never names a refused credential to it. One thing is
said wrong until the API follows: a Check whose server answers 401 says the
relay did not answer, since an older API does not read the probe's
`unauthorized`. Nothing is changed by it. An older API reads `other_error` as
the refusal it is, and still ends a person's sign-in on `other`.

An older relay says `other` for an error in words OAuth does not name too, so a
newer API asks again where it was refused: it ends nothing it should keep.

## Tests

A test sits beside its module, and starts no server but stubs on loopback: no
test reaches the network. `adapters/net/guardedFetch.test.ts` holds the guard
to every rule above, with stub servers on loopback and a fake lookup whose
"public" answers are in documentation ranges that route nowhere: `http` to a
public host, a name that resolves to `10.0.0.5`, answers that mix a public
and a private address, the metadata address in each of its spellings, every
3xx, an answer past its size (declared, streamed, compressed, and however it
is read), loopback only with `allowLoopback`, the connection going to the
address checked and a name that resolves elsewhere later, one lookup per
connection, at most 32 connections to one server (the rest queued), only
HTTP/1.1 offered (read from the ClientHello), the timeout
before and during the body, an answer the platform cannot carry, and errors
that quote neither what the server sent nor the address given. `placeOf` is
tested on its own, for what is public as well as what is not, with no
connection.

`adapters/mcp/upstream.test.ts` holds the upstream and the probe to their
rules through the guard, against `stubMcpServer.ts` and servers written by
hand for answers the SDK's own server never sends: the tools and which are
read-only, one hash whatever the order or the fields the SDK drops, every
page, the list's limits (1001 tools, a 3 MiB description), an answer past
the guard's cap declared or streamed (event stream and JSON, failing at
once), a refused connection, a server that never answers, a refused key
(and the key sent on every request), HTML, what is not JSON-RPC, a server
with no tools, a handshake that is not MCP (not JSON, not JSON-RPC, no
handshake, a protocol version MCP lacks) and the session it issued ended,
an answer that ends without answering (an empty event stream, a 202), a
list that comes back to a cursor, pages whose answers hold more than their
tools, a few of a server's pings answered and thousands refused within the
budget; that only the guard connects (a name its lookup puts on a private
address, a redirect within the server's origin, no standing GET); that a
probe without a signal does not typecheck; the session ended, and a call's
result, its tool's error, the server's MCP error (the credential redacted)
and the caller's own abort, and an app's document read through the guard (its
policy kept, the server's error its own, a document past the cap refused).
`domain/domain.test.ts` holds the canonical JSON, the doors' addresses as
written and what the relay says as it starts or cannot,
the limits (the API's, read from its reader), the depth, the words, the
cleaning of a server's, the credential masked everywhere (keys,
`__proto__`, 100 000 levels), the run token's shape, a credential's
headers and what a tool's `_meta` says of its app (`appOf`: its document by
either key, none past the cap or of another scheme, and which visibilities
leave the model out). `upstream.test.ts` also holds the run door's part: progress passed
on, a changed list heard, a session the server ended (and no `DELETE` for
it), and a broken event failing only its own request while another call's
answer is open, and events split anywhere (1, 3 and 7 bytes at a time).

`application/application.test.ts` holds the use cases with fakes for every
port: the cache (a minute at most, its own `until`, a 404 for one server, a
410 for every server, the API down, one ask at a time, an ask from before a
410, one run's open asks holding back no other run's, a 404 kept 5 s and at
most 1024, letting go at the sweep), the reporter (every five seconds, a full batch at once, kept while the
API takes none and at most 1000, a refused report dropped, a run's refusals
past twenty a turn counted, closing), and
the run door (the granted tools only, a refusal in words, a call reported,
a grant removed stopping calls once the cache runs out and never served
after the 404, each live list's hash, a grant lowered to read, eight calls
at once, the credential masked in a result, a definition and a progress
line, the server's own words, a call stopped, a session its server ended or
whose connection changed, a recheck, lists asked together answered by one,
a list counted toward the calls, an open's handshake holding a slot; an open
and a list waiting for a slot, answered once one frees and refused in the
same words past `connectMs`, at most `sessionsPerRun` of them waiting and the
rest refused at once, and one given up, its agent gone or its session closed,
keeping no place and handed no slot; an open that failed unnamed logged with
the credential it quotes scrubbed by what the door alone holds, then let go), the
run door for an MCP app (a granted tool's app passed and its document read
from its server and reported, by either key; every other read refused in
words and unsent; a tool only an app may call left out and refused; a
session that never listed listing first; an app's call held to the grant; a
read stopped once the grant of its tool goes; the credential masked in a
document; a read held to the run's calls; a failed read in the relay's
words), and the probe (the credential masked in its tools, the hash of the list as sent).
`adapters/mcp/runServer.test.ts` drives
the run server in process with the SDK's own client: the path, a bare 401, a
token of another shape or a forged tag before its body, the door or a slot,
a JSON-RPC batch refused, a session checked before its body, an initialize's 64 KiB, a body past the
cap by its length and in chunks, a session's larger cap, a session its
server ended as it opened, the 400 before `initialize`, 502 and 503, refusals in
words alone, method not found, an app's document read and no resource
listed, progress and a changed list, a session under
another token or server, a session the door ended, the idle sweep, the
sessions of a run (initializes that come together included), an initialize
in the door stopped as its agent goes away or the server closes (answered as
stopping) and closing.
`adapters/node/node.test.ts` holds the hash, the secret compared as two
32-byte digests (`timingSafeEqual` spied), the run token's tag (the test
vector the API's `relayTokens.test.ts` holds too), the health check, the
internal door and the listeners (a connection whose body had not arrived when
it was answered is ended with the answer, `Connection: close`; each door on
its own host, shown by an address no interface has that only the door given it
cannot listen on, and a part that needs `::1` and is skipped where it cannot be
bound; the run door stopped when the internal one cannot listen, and the error
naming the door that failed; a request's id kept, made or replaced, on every
answer, and one access line each by its route's template, none for the health
check), and the failures each door logs as `err`: an MCP server's that quotes
the connection's key and a `?token=` URL arrives with both scrubbed, cause
included; `adapters/api/relayApi.test.ts` the API's routes against
`fakeApi.ts`, with the levels of what it logs. `relay.test.ts` holds the whole: the relay `startRelay`
builds, on port 0, asking `fakeApi.ts`, reaching `stubMcpServer.ts`, driven
by the SDK's client as an agent's CLI: only its tools, a wrong token (a
forged tag never asked of the API), a flood of forged tokens that stops no
minted one, a session under another token, `server/discover`, a redirect,
the internal door, the health check on both doors (its 503 while sessions are
still ending included), the start-up error, an agent that connects while its
run has eight calls open waiting for one to end, lists asked together reaching
the server once, a report
for every call, the credential masked and progress passed on, a grant
removed, a run that ended mid-session, an idle session the sweep ends, and
an MCP app end to end (its tool passed with its `_meta.ui`, its document read
from the server connected with the credential masked, its calls held to the
grant, a tool only it may call refused, every other read refused and unsent,
each reported; and a server that serves no document), an agent's request id on
its answers and lines and never sent on, the idle sweep's line with no
`mcp-session-id`, and a run's token and its connection's key in the logger's
secrets while a session and the cache hold them, and only then. A test reads
what was logged through `@consola/logging/testing`'s `memoryLog`, which runs
the logger's own redaction and scrub. `config.test.ts` (the secrets the
configuration must give the logger, the internal door on loopback whatever
`HOST` says, each host an address or a name, every problem at once) and
`boundary.test.ts` hold the rest.
