# AGENTS.md

This file guides coding agents working in `packages/conversation`
(`@consola/conversation`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/conversation`.

## What it is

A conversation's wire: what a host and its clients say to each other about a
thread. It is t3code's thread protocol, which Consola keeps as its own, forked
out of the last copy of t3 (`vendor/t3code/UPSTREAM.md`, "Forked out of this
folder") by 42.2 (Linear CON-170) of project 42 ("The t3 fork"):

- the thread's ids (`ThreadId`, `TurnItemId`, `CommandId`, …);
- t3's 26 item kinds (`OrchestrationV2TurnItem`), the thread's projection, its
  shell and its stored events;
- the commands a client dispatches (`OrchestrationV2Command`) and the stream
  items it reads (`OrchestrationV2ThreadStreamItem`);
- the thread's RPC methods: `WsThreadRpcGroup` (every `orchestration.*` method
  and the four `mcpApps.*` ones, with `RpcScopeAuthorization`),
  `ORCHESTRATION_V2_WS_METHODS`, `MCP_APPS_WS_METHODS` and the orchestration
  protocol's version (`ORCHESTRATION_PROTOCOL_VERSION` and where it travels);
- MCP apps' shapes (`mcpApps.ts`) and checks (`mcpApp.ts`: an app's resource
  URI, its content security policy, the documents' bootstraps);
- the helpers both ends use to read the wire the same way: the socket's frame
  parts, the bounded snapshot, deduplicated bodies, a run's failure, the manual
  continuation and the timeline (the entry points below);
- the envelope of an ended session's record (`conversationRecord.ts`, 42.4,
  CON-172): what is kept of a conversation once its host has gone ("An ended
  session's record", below).

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code, and it
is a contract other people build against (root `AGENTS.md`, "Licensing"). The
record's envelope is Consola's own code, MIT like the rest.

## Where each file came from

Names, tags, schemas and files are t3's, unchanged but where listed here, so
the wire is the same: a client of t3's speaks to a host built on this package.
t3's names stay until 42.51 (CON-219).

- **From `contracts`, whole:** `assistantCitations.ts`, `baseSchemas.ts`,
  `chatAttachment.ts`, `checkpointDiff.ts`, `composerContext.ts`, `mcpApps.ts`,
  `modelSelection.ts`, `orchestrationDispatch.ts`, `orchestrationProject.ts`,
  `orchestrationV2.ts`, `orchestrationV2IdTable.ts`, `threadPullRequest.ts`,
  `threadSearch.ts`, `threadTags.ts`, `threadTitle.ts`.
- **From `contracts`, the part the wire names:** `agentFeedback.ts`, `auth.ts`,
  `environment.ts`, `guestShare.ts`, `issue.ts`, `model.ts`, `project.ts`,
  `providerInstance.ts`, `providerPolicy.ts`, `providerRuntime.ts`,
  `pullRequest.ts`, `sourceControl.ts` and `rpc.ts`. Each keeps its name, and
  holds the declarations the thread's modules reach and nothing else (a
  provider instance's id, a model selection, the runtime and approval modes,
  token usage, a pull request's state, the auth scopes the RPC error names);
  the rest of the file stays in `contracts`, which imports what moved from
  here. Two private constants are in both (`AuthReviewWriteScope`,
  `TrimmedNonEmptyStringSchema`), so neither side exports a name t3 kept
  private. `rpc.ts` holds the thread's part of t3's `WsRpcGroup`;
  `contracts`' `WsRpcGroup` merges `WsThreadRpcGroup` into the rest, so the
  methods, their schemas and their middleware are t3's.
- **From `shared`, whole:** `mcpApp.ts`, `socketFrameParts.ts`,
  `orchestrationV2BoundedSnapshot.ts`, `orchestrationV2DedupedBodies.ts`,
  `orchestrationV2ThreadError.ts`, `orchestrationV2ManualContinuation.ts`,
  `orchestrationV2Timeline.ts`.
- **Their tests** came with them. `mcpApp.test.ts`'s cases for `shared`'s
  `toolOutput.ts` (`mcpAppFromToolItem`) stayed in `shared`, as
  `toolOutput.mcpApp.test.ts`.
- **Consola's own:** `conversationRecord.ts` and its test (42.4), which t3
  has no counterpart of.
- **Changed:** `RpcScopeAuthorization`'s key is
  `@consola/conversation/rpc/RpcScopeAuthorization` (t3's was
  `t3/contracts/RpcScopeAuthorization`). A middleware's key names it in the
  Effect context and never travels, so the wire is unchanged.

Harness-specific parts of `contracts` (each harness's settings, the provider
and instance configs, usage limits) are 42.3's (CON-171, `harness-core`), which
imports this package; what is left of `contracts` and `shared` after the port
is 42.54's (CON-222).

## How it is imported

- `@consola/conversation`: `src/index.ts`, every file from `contracts`, under
  the names `@t3tools/contracts` exported them (`orchestrationV2IdTable.ts`
  stays internal, as in t3).
- `@consola/conversation/<helper>`: each file from `shared`, an entry point of
  its own, as `@t3tools/shared/<helper>` was (`package.json` `exports`).
- `@consola/conversation/conversationRecord`: the record's envelope, an entry
  point of its own, so the barrel stays what `contracts` exported.

Everything that speaks the wire imports it: `@consola/host`, the copied t3
packages and lifted server under `vendor/t3code` (the orchestration and the
providers), `@consola/agent-ui`'s copy of t3's chat, and
`@consola/cloud-session-e2e`'s test. Later, `harness-core` (42.3) and
`conversation-client` (42.24, CON-192), which reads a stored record back
(42.27, CON-195).

## An ended session's record

A cloud session's conversation lives in its sandbox's memory, and the sandbox
stops after ten idle minutes. To show an ended conversation, the session host
prints its record (42.23, CON-191), the runner copies it out in numbered
batches and seals it (42.22, CON-190, over `runner-protocol`'s messages, 42.20,
CON-188), and cloud-api keeps it and serves it back (42.21, CON-189). The
envelope is the one shape all of them agree on, in `src/conversationRecord.ts`.

**What it holds.** One JSON object, `CONVERSATION_RECORD_VERSION` (1) of
`CONVERSATION_RECORD_FORMAT`:

- `format` and `version`;
- `threadId`: which conversation it is (on a host, the session's id);
- `startedAt` and `endedAt`, ISO times: when the session started and ended;
- `events`: the thread's stored events, in the order the host's
  `events(after)` replays them (`OrchestrationV2StoredEvent`:
  `{ sequence, commandId, event }`, projected for the wire, each in the wire's
  JSON, `encodeConversationRecordEvent`). The first is the thread's creation
  (`thread.created`), and a sequence only grows; the host's store numbers every
  thread's events together, so they need not be consecutive;
- `appDocuments`: the MCP app documents the record names, each by the
  `attachmentId` its tool item's app reference names, with the saved
  document's `sha256` (lowercase hex), its length in `bytes` and the `csp` the
  tool declared (as `readMcpAppCsp` keeps it). The documents' bytes are not in
  the record: they travel and are kept beside it, as blobs named by their hash,
  so a document (up to `MCP_APP_MAX_HTML_BYTES`, more than a socket frame)
  never has to fit in a part of the record, and whoever serves one checks it
  against its hash. 42.46 (CON-214) carries and keeps them; until then a
  record names none;
- `cutOff`: null for a whole record, or why it is not
  (`CONVERSATION_RECORD_CUT_OFF_REASONS`): `copy-fell-behind` (the host left
  events out rather than hold up a turn), `too-large` (the record reached its
  size cap) or `unfinished` (the session ended before its host said the record
  was done: a crash, the sandbox's lifetime). A new reason joins the reader
  before any writer uses it.

`encodeConversationRecord` writes the fields in the order they become known:
the head (`format`, `version`, `threadId`, `startedAt`) as the copy begins,
then the events and the documents as the session stores them, then the end
(`endedAt`, `cutOff`) at the seal.

**cloud-api never opens it.** Every field but `events` is the record's frame:
ids, times, hashes, a policy's domains and a reason, and no item and no text
of the conversation. A side that never parses an item (the runner, cloud-api,
which imports no conversation package) stores, serves and assembles a record
by its frame alone, with `events` an array of JSON values it does not open,
each part's events in order. So a new kind of item needs no cloud-api deploy.
Sizes and caps are `runner-protocol`'s (42.20): the envelope states none.

**Reading it** (`readConversationRecord`) is for the packages that read
items: the host's tests now, `conversation-client` later. It returns
`{ ok: true, value }` or `{ ok: false, reason }`, and never throws.

- **The frame is strict.** An unknown `format` or `version`, a missing field,
  a field the record does not name, a value that is not what the field names,
  a document named twice and a policy holding what an app's policy may not are
  refused. A change a reader of a version could misread is a new version, and
  the reader keeps reading every version it ever read, since a record is kept
  long after its host is gone.
- **The events read as the wire reads them.** Each decodes through the wire's
  own stream item (`OrchestrationV2ThreadStreamItem`'s `event`), so an event
  or a turn item of a type the reader does not know is kept as an
  `unknown-event` and skipped, and a field a newer host added is left out: a
  record written by a newer host still reads, as its live stream did. A known
  event must decode in full. An event of another thread, out of order, or a
  first event that is not `thread.created` is refused, and so is a whole
  record (`cutOff` null) with no event.
- **A reason names the field** (`events[3].event.payload.status`) and what was
  expected there, never what the field held, so it can be logged. Of the
  problems a union reports, the reason names the deepest.

**Reading it back** (`conversationRecordStream`): the record as the thread
stream a client joining at the thread's creation would have read, a snapshot
of the thread as created, then every event after it. A client folds it with
the reducer it folds the live stream with (t3's `applyThreadStreamItem`), so
the stored conversation shows as the live one did. `@consola/host`'s
`rpcServer.test.ts` (t3's client over the host's socket, the `simple` replay)
and `threadRuntime.test.ts` (`tool_call_denied_write`, with its approval) fold
a replayed session both ways, live and from its record after JSON, and find
the same projection (`testing/conversationRecord.ts`).

**One thread.** A record holds the session's own thread. An agent run's
dispatched agents' threads are not in it: project 41 makes each agent a run of
its own, with its own record. Keeping a record is not resuming it: a
conversation that outlives its sandbox is project 27's (and, for an
orchestrator, CON-39's).

## The rule

The package is a contract: it does no I/O and loads anywhere, a browser
included, as `factory-spec` does. `src/boundary.test.ts` enforces it from the
syntax tree:

- a source file imports only the modules of `effect` the wire uses
  (`EFFECT_MODULES`, sixteen today) and other source files in `src/`: no
  other package, no other module of `effect` (some do I/O themselves:
  `effect/http/FetchHttpClient` calls `fetch`), no `node:` builtin, no test
  code. Of a module that also holds members that reach the machine, only the
  members it is listed with: `effect/socket/Socket`'s `Socket` and `make`
  (never `layerWebSocketConstructorGlobal`, which calls `globalThis.WebSocket`)
  and `effect/DateTime`'s `toEpochMillis` (never `nowUnsafe`). A module or a
  member joins the list only once what it reaches is read, and the test fails
  on a listed one the wire no longer uses. `package.json` has one dependency,
  `effect`;
- it refers to no global that reaches the machine (`MACHINE_GLOBALS`): the
  process, the network, storage, `crypto`, `console`, `document`, `window`, the
  clock and the timers. Globals that do no I/O (`JSON`, `URL`, `TextEncoder`)
  are fine, and so is code in a string (`mcpApp.ts`'s bootstraps, which run in
  an app's frame);
- every Effect key it declares (a service, a reference, an RPC middleware)
  starts with `@consola/conversation/`, as effect-tsgo's `deterministicKeys`
  asks of a package;
- `src/index.ts` holds only `export … from`, and every entry point in
  `package.json` is a file under `src/`.

Tests may reach the machine and import the package's `devDependencies`, but no
file imports a workspace package or leaves `src/`.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests (`vite.config.ts`, the package's own) and `effect-tsgo`
(hoisted, `pnpm-workspace.yaml`) for types, over the vendored
`tsconfig.base.json`.

```bash
pnpm --filter @consola/conversation test        # vp test run
pnpm --filter @consola/conversation typecheck   # effect-tsgo tsrs --noEmit
```

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it. Biome, Oxlint and
CodeQL skip it, as they skip `vendor/`, until 42.52 (CON-220) brings the forks
under them (`biome.jsonc`, `oxlint.config.mts`, `.github/workflows/codeql.yml`).
