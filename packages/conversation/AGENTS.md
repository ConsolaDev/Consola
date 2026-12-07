# AGENTS.md

This file guides coding agents working in `packages/conversation`
(`@consola/conversation`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/conversation`.

## What it is

A conversation's wire: what a host and its clients say to each other about a
thread. It is t3code's thread protocol, which Consola keeps as its own, forked
out of the last copy of t3 by 42.2 (Linear CON-170) of project 42 ("The t3
fork"; root `AGENTS.md`, "The packages forked out of t3code"):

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
  URI, its content security policy, the documents' bootstraps, and an app's own
  words quoted for the model, `quoteMcpAppText`: no `<` that could close the
  block they ride in, no line that opens as one of Consola's notes);
- the helpers both ends use to read the wire the same way: the socket's frame
  parts, the bounded snapshot, deduplicated bodies, a run's failure, the manual
  continuation and the timeline (the entry points below);
- the envelope of an ended session's record (`conversationRecord.ts`, 42.4,
  CON-172): what is kept of a conversation once its host has gone, its events
  around `@consola/runner-protocol`'s frame ("An ended session's record",
  below);
- the reducer a client applies to what the wire sends
  (`orchestrationV2Projection.ts`: `applyOrchestrationV2ProjectionEvent`) and
  the stream's fold over it (`applyThreadStreamItem`,
  `initialThreadStreamState`, `ThreadStreamState`), so every reader of a
  thread's stream folds it the same way (42.55, CON-223).

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code, and it
is a contract other people build against (root `AGENTS.md`, "Licensing"). The
record's envelope is Consola's own code, MIT like the rest.

## Where each file came from

Names, tags, schemas and files are t3's, unchanged but where listed here, so
the wire is the same: a client of t3's speaks to a host built on this package.
42.51 (CON-219) gave t3's names in it Consola's: identifiers, messages, and the
notes Consola puts before a message it did not take from the person (`[Consola:
the agent in Consola thread … sent this message, not the user.]`, t3's `[T3
Code: …]`). What keeps t3's name keeps it for a reason (root `AGENTS.md`, "The
packages forked out of t3code"): above all the MCP server t3's adapters give
an agent (`t3-code`) and its tools (`t3_thread_send`, …), which models are
taught and records hold. `quoteMcpAppText` still escapes a line that opens as
t3's note as well as Consola's, since histories and records hold t3's. Field
names on the wire stay t3's (`t3McpApp` beside an app's tool result, the
`<t3_context>` envelope), as a client of t3's reads them.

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
- **From `conversation-client`, moved** (42.55, CON-223):
  `orchestrationV2Projection.ts` with its test, and `threadPullRequestLink.ts`
  beside it, `@consola/conversation-client`'s fork of `client-runtime`'s
  `state/orchestrationV2Projection.ts` and `state/threadPullRequestLink.ts`,
  and the fold of its `state/threadStream.ts`. The orchestration's
  `ThreadLiveEventCoalescer.test.ts` and the host's record tests fold with
  the client's own reducer, and neither may depend on `conversation-client`
  (it devDepends on the host, which depends on the orchestration: a cycle).
  `conversation-client`'s `state/thread-stream` re-exports the fold, so it
  exports the same names as before.
- **Consola's own:** `conversationRecord.ts` and its test (42.4), which t3
  has no counterpart of; `attachmentUpload.ts` and its test (CON-232, "An
  attachment's upload", below); `turnItemImage.ts` and its test ("An item's image", below);
  `sideChats.ts` (CON-262: `sideChats.subscribe`,
  the session's side chats as its host lists them, which t3's client read from
  its shell; `SideChatsRpcGroup`, merged beside the thread's as the upload's
  is); `running.ts` (what a session's agent has running beyond its thread:
  its local servers, and the stop of one or of one command,
  `RunningRpcGroup`) and `runningCommands.ts` with its test (which commands a
  thread has running, read from the thread); `worktrees.ts` and its test (a
  conversation's own worktree, below); and the frame cap in `socketFrameParts.ts`
  (42.26, CON-194), with its test: `SOCKET_FRAME_MAX_BYTES` (16 MiB, the session
  gateway's cap, which every cloud conversation's frames live under) and
  `socketFrameFits` and `socketFrameBytes`, a frame's UTF-8 size counted as
  `splitSocketFrame` counts it. A transport with no cap of its own (the
  desktop's `MessagePort`, `conversation-client`'s `connection/messagePort.ts`)
  refuses a frame over it both ways, and main's relay to the machine host reads
  the same number. And a bound on what `joinSocketFrameParts` joins,
  `SOCKET_JOINED_FRAME_MAX_BYTES` (64 MiB: above one frame's cap, since a long
  thread's snapshot can join larger, but bounded, so a host that keeps sending
  parts cannot fill a page's memory): parts that would join past it are
  dropped as they come and the pull fails with close `1009`, whatever the
  transport, so the client's session ends. A whole frame is left to its
  transport's own cap.
- **Changed:** `RpcScopeAuthorization`'s key is
  `@consola/conversation/rpc/RpcScopeAuthorization` (t3's was
  `t3/contracts/RpcScopeAuthorization`). A middleware's key names it in the
  Effect context and never travels, so the wire is unchanged.

The harness parts of `contracts` (each harness's settings, the provider and
instance shapes, usage limits) went to `@consola/harness-core` in 42.3
(CON-171, `packages/harness-core/AGENTS.md`), which imports this package; this
package never imports it. What the orchestration used of the rest of
`contracts` and `shared` moved into it in 42.54 (CON-222).

## How it is imported

- `@consola/conversation`: `src/index.ts`, every file from `contracts`, under
  the names `@t3tools/contracts` exported them (`orchestrationV2IdTable.ts`
  stays internal, as in t3).
- `@consola/conversation/<helper>`: each file from `shared`, an entry point of
  its own, as `@t3tools/shared/<helper>` was (`package.json` `exports`).
- `@consola/conversation/conversationRecord`: the record's envelope, an entry
  point of its own, so the barrel stays what `contracts` exported.
- `@consola/conversation/attachmentUpload`: an attachment's upload, an entry
  point of its own for the same reason.
- `@consola/conversation/attachmentRead`: an attached image, read back from the
  session's host (`attachments.read`, Consola's own: `AttachmentReadRpcGroup`,
  merged beside the thread's as the upload's is), an entry point of its own for
  the same reason. A chunk at a time, from an offset, only of an image a message
  of the thread shows.
- `@consola/conversation/turnItemImage`: an image of one of a thread's items,
  an entry point of its own for the same reason.
- `@consola/conversation/sideChats`: a session's side chats (CON-262), an entry
  point of its own for the same reason.
- `@consola/conversation/running`: the local servers a session's agent has open,
  and the stop of one, or of one command it left running, an entry point of its
  own for the same reason.
- `@consola/conversation/runningCommands`: `runningCommandsOf`, the commands a
  thread's agent has running, from the thread's background tasks and its running
  command items, each listed once, under one key for its whole life. The host and
  the views read this one rule. A
  task marked `ended` (`PendingBackgroundTaskFields`: it is over, and listed
  only until the agent is told) is not among them.
- `@consola/conversation/worktrees`: a conversation's own worktree ("A
  conversation's own worktree", below), an entry point of its own for the same
  reason.
- `@consola/conversation/sandboxLink`: Consola's sandbox link tool as the
  wire names it (42.49, CON-217, Consola's own, with no import):
  `CONSOLA_MCP_SERVER` (`t3-code`), `SANDBOX_LINK_TOOL`
  (`consola_sandbox_link`) and `sandboxLinkPortOf`, the port a tool row asked
  for when the row is that tool, as Claude (`mcp__t3-code__…`) or Codex
  (`t3-code.…`, `t3-code-direct.…`) names it. The host lists the tool by that
  name and `@consola/conversation-ui` finds its row by it; only the port is
  read from a row.
- `@consola/conversation/orchestrationV2Projection`: the reducer and the
  stream's fold, an entry point of its own for the same reason.
  `conversation-client` folds with it (its `state/thread-stream` re-exports
  the fold), and so do the orchestration's `ThreadLiveEventCoalescer.test.ts`
  and the host's `testing/conversationRecord.ts`.

Everything that speaks the wire imports it: `@consola/host`,
`@consola/orchestration`, `@consola/cloud-session-e2e`'s test,
`@consola/harness-core`, `@consola/harness-testing` (the replay transcript's
shapes, which its reader decodes), `@consola/harness-acp` (the shared ACP
adapter), the ACP harnesses on it (`@consola/harness-grok`, `harness-kiro`,
`harness-fx`, `harness-acp-registry`), `@consola/harness-opencode`,
`harness-pi`, `harness-muse`, `harness-cursor`, `harness-claude`,
`harness-codex` and `harness-antigravity`, and `conversation-client` (42.24,
CON-192), which reads a stored record back (`state/conversation.ts`, 42.27,
CON-195). The session gateway (`apps/session-gateway`) imports
`@consola/conversation/mcpApp` alone, for `mcpAppDocumentResponse`, with which
it answers an ended session's saved app documents (42.45, CON-213): its core
is web-standard, so it holds that module to its one import
(`effect/Predicate`), and a change that gives `mcpApp.ts` another import fails
the gateway's boundary test.

## An ended session's record

A cloud session's conversation lives in its sandbox's memory, and the sandbox
stops after ten idle minutes. To show an ended conversation, the session host
prints its record (42.23, CON-191), the runner copies it out in numbered
batches and seals it (42.22, CON-190, over `runner-protocol`'s messages, 42.20,
CON-188), and cloud-api keeps it and serves it back (42.21, CON-189).

**Two packages, one record.** The record is one JSON object. Its frame
(`format`, `version`, `threadId`, `startedAt`, `appDocuments`, `endedAt`,
`cutOff`) is `@consola/runner-protocol`'s (`packages/runner-protocol/AGENTS.md`,
"An ended session's record", which says what each field holds and who writes
it), so the runner, cloud-api and the session gateway read, write and
assemble a record with that package alone, and never open an item: a new kind
of item needs no cloud-api deploy. Its `events` are this package's, in
`src/conversationRecord.ts`, which builds on the frame and re-exports its
version, format, cut-off reasons and document descriptor.

**The events.** The session's own thread's stored events, in the order
`ThreadHandle.events(after)` replays them (`OrchestrationV2StoredEvent`:
`{ sequence, commandId, event }`), each in the wire's JSON
(`encodeConversationRecordEvent`, what the host writes for each). The first is
the thread's creation (`thread.created`), and a sequence only grows: the
host's store numbers every thread's events together, so they need not be
consecutive. Only the session's own thread: `ThreadHandle.events` is that
thread's, and an agent run's dispatched agents' threads, which the host's
store holds beside it, stay out (the reader refuses an event of another
thread). Project 41 makes each agent a run of its own, with its own record.

**What the record keeps is the wire's projection.** The events are projected
for the wire as the host's socket sends them: command output and large diffs
the wire left out (`outputOmitted`, the capped checkpoint file lists) stay
out, and an ended conversation cannot fetch them on demand, as a live one
can.

**Reading it** (`readConversationRecord`) is for the packages that read
items: the host's tests, and `conversation-client`, which shows an ended
session from its record (its `AGENTS.md`, "A live session, then its
record"). It reads the frame
with runner-protocol's `readConversationRecordFrame`, then each event, and
returns `{ ok: true, value }` or `{ ok: false, reason }`. It never throws.

- **The frame's rules are runner-protocol's**: an unknown `format` or
  `version`, or a missing or malformed head or end field, refuses the record;
  a field it does not name is left out; a document it cannot keep (a repeated
  id, a policy t3 would not keep, a size over the cap) is left out and named
  in `droppedAppDocuments`, and the rest reads, the tool shown as a plain row.
- **The events read as the wire reads them.** Each decodes through the wire's
  own stream item (`OrchestrationV2ThreadStreamItem`'s `event`), so an event
  or a turn item of a type the reader does not know is kept as an
  `unknown-event` and skipped, and a field a newer host added is left out (an
  item's, or the event's own beside `sequence`, `commandId` and `event`): a
  record written by a newer host still reads, as its live stream did. A known
  event must decode in full. An event of another thread, out of order, or a
  first event that is not `thread.created` is refused, and so is a whole
  record (`cutOff` null) with no event.
- **The host is untrusted**, and an event can nest deeper than Effect's
  decoder can walk on the stack (an accessibility tree in an image's source,
  say), where Effect's `Result` adapter throws. The reader refuses such an
  event (`could not be decoded`) instead of throwing.
- **A reason names the field** (`events[3].event.payload.status`) and what was
  expected there, never what the field held, so it can be logged. Of the
  problems a union reports, the reason names the deepest. A key it quotes is
  cut to 64 characters (`KEY_MAX`), and the message to 160 (`MESSAGE_MAX`),
  since a record's keys can be the host's.
- **The version rule** is the frame's: an optional field that a reader which
  does not know it can leave out keeps the version, and readers leave out
  what they do not know; a change a reader could misread is a new version,
  and readers deploy first.

**Reading it back** (`conversationRecordStream`): the record as the thread
stream a client joining at the thread's creation would have read, a snapshot
of the thread as created, then every event after it. A client folds it with
the reducer it folds the live stream with (t3's `applyThreadStreamItem`), so
the stored conversation shows as the live one did. `@consola/host`'s
`rpcServer.test.ts` (t3's client over the host's socket, the `simple` replay)
and `threadRuntime.test.ts` (`tool_call_denied_write`, with its approval) fold
a replayed session both ways, live and from its record after JSON, and find
the same projection (`testing/conversationRecord.ts`).

**Held to t3's checks.** `src/conversationRecord.test.ts` holds the frame's
copies of t3's rules to t3's own code: a policy is kept by the frame exactly
when `readMcpAppCsp` keeps it whole, and the largest document t3 can save
(`injectMcpAppCsp` of a document at `MCP_APP_MAX_HTML_BYTES` with every
policy list full) is under `CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES`.

Keeping a record is not resuming it: a conversation that outlives its sandbox
is project 27's (and, for an orchestrator, CON-39's).

## An attachment's upload

A message names its attachments by the ids its host stored them under
(`ChatAttachment`); the bytes go up first, never inside the message's frame,
since a message with several 10 MiB images would pass the 16 MiB a frame may
carry (`SOCKET_FRAME_MAX_BYTES`) and the socket would close. t3 persists a
message's images inside one request (`assets.persistChatAttachments`) and a
file over HTTP to a signed URL; neither reaches a session's host through a
port the desktop relays, so Consola's upload is its own
(`src/attachmentUpload.ts`, CON-232), over the conversation's own connection:

- **One method**, `attachments.upload` (`AttachmentUploadRpcGroup`, which a
  host merges beside t3's group and `conversation-client` beside the
  thread's): one chunk per request, at most
  `ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES` (512 KiB, about 700 KB of base64 in its
  frame), with the upload's description on every chunk. The client names the
  upload (`uploadId`, a v4 UUID, never a path) and sends a first chunk with
  no bytes to ask how much the host holds; the host answers `receiving` with
  its count, or `stored` with the attachment, which it answers again for the
  same id, so a message sent again uploads nothing twice and a chunk lost with
  its socket goes again from where the host got to.
- **What may be attached** is the wire's limits: an image of the four raster
  types every provider reads (PNG, JPEG, GIF, WebP; never SVG) up to 10 MiB, a
  file of any type up to 50 MiB (one that says it is an image, an SVG say, is
  stored as `application/octet-stream`: the host checks no file's bytes, and
  never lets one pass for an image), a name of at most 255 characters on one
  plain line (no control character, no line or paragraph separator, no
  invisible formatting character such as a right-to-left override: a name is
  shown, and quoted in the agent's prompt by harness-core's
  `quoteAttachmentName`),
  at most 100 per message, 80 MiB of images together, and
  `ATTACHMENT_MESSAGE_MAX_BYTES` (128 MiB) of attachments in all, of which a
  host holds at least twice unsent, so a whole message always uploads.
  `attachmentRefusal` and `attachmentsRefusal` say why in words, before any
  byte is sent; `messageAttachmentLimitRefusal` is the rule on what one
  message (or one answer) carries together, which the host asks again of
  what a message names, as it stored them; `attachmentTypeOf` says which a
  file is sent as.
- **A refusal** is `AttachmentUploadError` with its `reason` (`too-large`,
  `not-an-image`, `not-this-thread`, `conflict`, `busy`, `failed`). What the
  host checks besides is the host's (`packages/host/AGENTS.md`,
  "Attachments").

## An item's image

The wire leaves out what a tool opened or returned as an image. A client that
draws one asks for it with `turnItems.readImage` (`src/turnItemImage.ts`,
Consola's own, `TurnItemImageRpcGroup`, merged beside the thread's methods as
the upload's is). It names the thread, the item and which image: the file the
tool opened (`viewed`), or one of its result's images by its place (`output`).
It never names a path. Each answer carries at most
`TURN_ITEM_IMAGE_CHUNK_MAX_BYTES` (1 MiB), the image's type as its bytes say it
is, and its whole size. A refusal is `TurnItemImageError`: `not-found` for every
reason there is no image to show, `failed` for the host's own failure. What the
host checks is the host's (`packages/host/AGENTS.md`, "An item's images").

## A conversation's own worktree

A conversation on the desktop's machine host can work in a worktree of its
own, which the host makes as its first message is sent
(`src/worktrees.ts`, Consola's own; `packages/host/AGENTS.md` says how the
host prepares it):

- **The first message asks for it.** `ConversationWorkspaceStart` is what a
  conversation may ask for: a new worktree from a base (`baseRef`, fetched
  from origin first or not, `startFromOrigin`), or an existing worktree by its
  path. It rides in the message as the orchestration's own deferred start,
  `message.dispatch`'s `dispatchMode: { type: 'defer_start', workspaceStrategy
  }`, so the message's run waits `preparing` until the host has made the
  worktree and bound the thread to it. It is a narrowing of
  `OrchestrationV2ThreadLaunchWorkspaceStrategy`: no `root`, no branch (the
  host names it, under `CONSOLA_BRANCH_PREFIX`, `consola/`), no tracked
  repositories. Effect's structs leave out a key they do not name as they
  decode, so a host reads what a message carries with
  `readConversationWorkspaceStart`, which decodes with `onExcessProperty:
  'error'` and answers null for anything wider, never a strategy cut down to
  one.
- **Two methods** (`WORKTREES_WS_METHODS`, `WorktreesRpcGroup`, which a host
  merges beside the thread's group and `conversation-client` beside the
  thread's, as the side chats' are): `worktrees.subscribeSetup` streams the
  preparation's snapshot for a thread, or null once there is none
  (`WorktreeSetupStreamEvent`), and `worktrees.setupAction` takes the setup
  card's actions (`cancel`, `retry`, `current-checkout`: work in the session's
  own folder instead) and answers whether it applied, and why not in words
  (`WorktreeSetupActionResult`). A host serves them for the session's own
  thread alone, and only one that says so: the environment's `worktrees`
  capability.
- **The setup's shapes** (`WorktreeSetupSnapshot`, its stages and phases,
  `WORKTREE_SETUP_STAGE_ORDER`, `worktreeSetupStageLabel`, the text caps) are
  the orchestration's `WorktreeSetupTracker`'s. They moved here from its
  `contracts/worktreeSetup.ts`, which re-exports them under the same names,
  so a client reads them without the orchestration.

## The rule

The package is a contract: it does no I/O and loads anywhere, a browser
included, as `factory-spec` does. `src/boundary.test.ts` enforces it from the
syntax tree:

- a source file imports only the modules of `effect` the wire uses
  (`EFFECT_MODULES`, sixteen today), `@consola/runner-protocol` by its name
  alone, and other source files in `src/`: no other package, no other module
  of `effect` (some do I/O themselves: `effect/http/FetchHttpClient` calls
  `fetch`), no `node:` builtin, no test code. Of a module that also holds
  members that reach the machine, only the members it is listed with:
  `effect/socket/Socket`'s `Socket`, `make` and the two errors a refused join
  fails with, `SocketError` and `SocketCloseError` (never
  `layerWebSocketConstructorGlobal`, which calls `globalThis.WebSocket`) and
  `effect/DateTime`'s `toEpochMillis` (never `nowUnsafe`). A module or a
  member joins the list only once what it reaches is read, and the test fails
  on a listed one the wire no longer uses. `package.json` has two
  dependencies, `effect` and `@consola/runner-protocol`;
- `@consola/runner-protocol` is allowed because the record's frame lives
  there ("An ended session's record") and it keeps this rule itself: no
  dependency, no I/O, loads anywhere (its own `boundary.test.ts`). It is built
  (`dist/`), so this package's checks need it built first, which Turborepo
  does (`pnpm exec turbo run test --filter=@consola/conversation`), and a
  change to it reaches every package that imports this one;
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
file imports another workspace package or leaves `src/`.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests (`vite.config.ts`, the package's own) and `effect-tsgo` (a
root devDependency) for types, over the root's `tsconfig.base.json`.

```bash
pnpm --filter @consola/conversation test        # vp test run
pnpm --filter @consola/conversation typecheck   # effect-tsgo tsrs --noEmit
```

Both read `@consola/runner-protocol` from its `dist/`: build it first
(`pnpm --filter @consola/runner-protocol build`), or run them through
Turborepo, which does.

CI checks it in the per-package matrix (`.github/scripts/ci-scope.mjs`), and
`pnpm test` runs it. Since 42.52 (CON-220), Biome, Oxlint and CodeQL read it
like Consola's own code (`biome.jsonc`, `oxlint.config.mts`,
`.github/workflows/codeql.yml`); the rules t3's code has a backlog of warn in
the forks alone, each with its Linear issue beside it (`oxlint.config.mts`,
`FORKS`).
