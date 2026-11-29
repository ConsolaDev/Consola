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
never enters a sandbox: the sandbox holds only a run's token for the relay,
and the relay adds the credential to each call on its way out.

It is an app of its own, deployed apart from the API (`apps/cloud-api`) and
the gateway (`apps/session-gateway`), because it connects to addresses
customers type and parses what those servers send back. A missed guard or a
parser's bug here costs only the calls passing through it then, never the
API's database, keys or tenants.

**Two doors, on two listeners**, so a firewall can tell them apart:

- **The run door** (`RUN_PORT`, 3300), for sandboxes:
  `/mcp/{server}` (Streamable HTTP), with `Authorization: Bearer <run token>`.
  Per MCP session the relay is an MCP server to the agent's CLI and an MCP
  client to the server, never a byte pipe: it lists and admits only the tools
  the run was given, and reports every call.
- **The internal door** (`INTERNAL_PORT`, 3301), for the API alone, never
  exposed to the internet: `POST /internal/probe` with
  `Authorization: Bearer <RELAY_SECRET>`, which connects to a server with the
  credential the API sends and answers its tools, so the API itself never
  connects to a customer's address.

What it asks the API, with `RELAY_SECRET` (`apps/cloud-api/AGENTS.md`, "The
relay"): `POST /api/relay/resolve` (what a run's token reaches on one server,
with which credential, until when) and `POST /api/relay/calls` (the calls it
made, in batches).

Built so far: the configuration, the rings, the guard, the MCP client to a
server (`adapters/mcp/upstream.ts`) and the probe the internal door answers
with (`application/probe.ts`). The doors themselves, the client of the API's
routes and the entry point come with the rest of Linear CON-227; until then
there is nothing to start.

## The rules

- **No database, no keys at rest.** The relay keeps nothing it is told: a
  credential lives in memory only as long as the answer that carried it (at
  most a minute, the answer's `until`), and is dropped on the API's first
  404 or 410 for its token. It signs nothing and holds no key of its own; its
  one secret is `RELAY_SECRET`, compared, never stored elsewhere.
- **Every connection out goes through the guard** (`adapters/net/guardedFetch.ts`,
  below), from both doors, but one: `adapters/api` calls the API, Consola's
  own, at `API_URL`, with the global `fetch` that `openapi-fetch` uses. What
  `boundary.test.ts` enforces, for every file but tests and `src/testing/`:
  - `node:dns`, `node:net` and `undici` are imported only in `adapters/net`;
    `node:http` only in `adapters/node`, and there by name alone and never
    its client (`request`, `get`, `Agent`, `globalAgent`, `ClientRequest`),
    so for listeners; `node:https`, `node:http2`, `node:tls`, `node:dgram`
    and `node:child_process` nowhere (`NETWORK_BUILTINS`: `node:*` in a
    layer's list allows none of them).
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
- **Logs carry no token, header, argument or result.** A line names a
  session's id, a server's or a tool's name, an outcome, a count, or an
  error's name or code, never an error's message, which can quote what a
  server sent.
- **The boundary** (`src/boundary.test.ts`, "The rings" below): no file, a
  test's included, imports another app, a workspace package, `jose`, a
  database client or a sandbox provider's SDK.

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
  it makes the relay send, and is set past `callsPerRun` so one run cannot
  take every connection to a server many factories share.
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
(`application/ports.ts`): `list`, `call` and `close`.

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
- **Its own times.** Connecting (the handshake) takes at most
  `LIMITS.connectMs`, a whole list as long again, a call `LIMITS.callMs`,
  and ending a session (`DELETE`) `LIMITS.closeMs`; a caller's `signal`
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
each with `readOnly` (`annotations.readOnlyHint === true`), and `toolsHash`;
or `unreachable` (a timeout included), `refused` (a 401 or 403, or an MCP
error of the server's), `not_mcp` or `too_large`, with the relay's words.
It ends the server's session before it answers. Its `signal` is required:
the API waits for an answer only 15 s (`RELAY_PROBE_TIMEOUT_MS`), while
connecting and listing each take up to `LIMITS.connectMs`, so the internal
door bounds the whole probe by `LIMITS.connectMs`. The `Hasher` it takes
(SHA-256, hex) is a port: its adapter comes with the doors.

## The rings

Imports point inward only, and `src/boundary.test.ts` fails on any that does
not. Each adapter holds one thing the relay speaks to, with the one library
that speaks it:

- `src/domain/` holds the rules and the values they speak of (`refused.ts`:
  why the guard refuses a connection; `limits.ts`, `tools.ts` and
  `words.ts`: the numbers, a server's tools and what the relay says), and
  `src/application/` the use cases and their ports (`ports.ts`,
  `probe.ts`). Both are pure: no package, no `node:` builtin, and no
  global that reaches the machine, the network or the clock
  (`MACHINE_GLOBALS`: `fetch`, timers, `Date`, `crypto`, `console`,
  `process`…).
- `src/adapters/api` is the API, over `openapi-fetch` alone, which calls it
  with the global `fetch`: the one connection out that is not the guard's.
- `src/adapters/net` is every connection out: `node:dns`, `node:net` and
  `undici`, and only there.
- `src/adapters/mcp` is MCP, both ways, over `@modelcontextprotocol/sdk`
  alone: it is handed the guard's `fetch`, never builds one.
- `src/adapters/node` is the listeners, over `node:http`'s server alone.
- No adapter reads the environment: `src/config.ts` is a pure parser of it,
  `src/compose.ts` the one place adapters are built, and `src/main.ts` the
  Node entry, the one file that reads `process.env`.
- `src/testing/` is the tests' own (stub servers on loopback, over
  `node:http` and `node:net`: `stubMcpServer.ts`, the SDK's `McpServer` with
  a fixed set of tools, set by its options alone); only a test reaches it,
  and the build leaves it out.
- AGPL-3.0-only, Consola's own; the MCP SDK, undici and openapi-fetch are MIT.

A layer with no file yet is listed in `TO_COME`, and the test fails once its
folder exists until its name leaves the list. To add a layer, add a row to
`LAYERS` in `src/boundary.test.ts` first.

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
  with no space.
- `API_URL`: the API's origin (`http://127.0.0.1:3100` in development).
- `HOST` (`127.0.0.1`), `RUN_PORT` (3300) and `INTERNAL_PORT` (3301, never the
  run door's): where the doors listen.
- `RELAY_ALLOW_LOOPBACK`: `true` or `false`, as the API's own: `true` lets a
  connection out go to this machine's loopback (development and tests, against
  a stub server); `false` or unset, never. Any other value refuses to start.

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
and the caller's own abort. `domain/domain.test.ts` holds the canonical JSON,
the limits (the API's, read from its reader), the depth, the words and the
cleaning of a server's. `config.test.ts` and `boundary.test.ts` hold
the rest.
