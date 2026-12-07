# AGENTS.md

This file guides coding agents working in `packages/conversation-client`
(`@consola/conversation-client`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`.
Paths below are relative to `packages/conversation-client`.

## What it is

A conversation's headless client: no React, no socket of its own, nothing a
browser cannot load. It connects to one session's host over the transport the
app hands in (a WebSocket, signed in with a pass it renews before it runs out,
or a `MessagePort` the app relays to its host, with no pass), keeps the
connection up (reconnects with
backoff, probes a live socket instead of replacing it), follows the session's
thread from the last sequence it applied, sends the thread's commands with a
`commandId` and resends a message by it after a lost socket, reads a session
that has ended from the record Consola keeps of it (and switches a live one to
it), and holds the presentation helpers and the MCP app host a view draws
with. The desktop's
renderer and cloud-web's services draw their conversations over it, through
`@consola/conversation-ui` (42.28, `packages/conversation-ui`), which is handed the
projection this package follows (`ConversationThreadState`) and opens no connection itself.
Desktop main follows each conversation open on the machine host over it too, headless, in Node,
on a `MessagePort` of its own (42.38, `apps/desktop/src/main/machineHost/follower/`, bundled
for main's CommonJS), for attention, snoozes, usage limits and names. It keeps only what those
read of each thread (`followThread`'s `retain`), since it follows every open conversation for as
long as Consola runs. It sends two commands: a conductor's prompt, queued behind whatever runs
(`startThreadTurn`, `creationSource: 'mcp'`), and the person's resume of a run a usage limit
stopped, once the limit reset (`startThreadTurn` with `manualContinuationOfRunId`, started at
once, `creationSource: 'web'`, which the orchestrator refuses while a request is pending, and
which main never sends for a settled conversation); it never answers a request or stops a turn.
`@consola/cloud-session-e2e` drives a cloud session end to end through it as a
page does (the built cloud app's pass and record routes, the session gateway, a
runner on local sandboxes; `packages/cloud-session-e2e/AGENTS.md`), so a change
here runs that test too.

It is a fork of the thread path of t3code's `client-runtime`, out of the last
copy of t3, by 42.24 (Linear CON-192) of project 42 ("The t3 fork"; root
`AGENTS.md`, "The packages forked out of t3code"). It is MIT, with t3's
`LICENSE` (t3's notice, verbatim): it is t3's code, edited as it was forked.
Its new files are MIT like the rest. `client-runtime` itself stayed in the
copy while `@consola/agent-ui`'s copy of t3's web chat still used the parts
this fork drops; both were removed in 42.55 (CON-223), and `conversation-ui`
had already taken the chat's place.

## Entry points

There is no root export; import the narrowest subpath, as in t3.

- `./connection`: the target (`HostConnectionTarget`: the session's id, a
  label, whether the host runs beside the client), the supervisor
  (`EnvironmentSupervisor`, its `state` and `session` as `SubscriptionRef`s,
  `connect`, `disconnect`, `retryNow`), the driver seam it reaches its host
  through (`ConnectionDriver`: one attempt's lease, which may end when its
  credential is renewed, and a check of a quiet socket's host), the WebSocket
  driver (`HostConnection.layerWebSocket`, below), the MessagePort driver
  (`MessagePortConnection.layer`, its `HostPort` and `PortProvider`, below),
  the address rules
  (`readHostAddress`, `isLoopbackHost`), the pass's provider type and timing
  (`PassProvider`, `passLifetimeMs`, `renewalTimeMs`,
  `RENEW_BEFORE_EXPIRY_MS`, `RENEW_NO_SOONER_THAN_MS` and the renewal's retry
  waits), `Connectivity` and `Wakeups` with layers for an
  app that reports neither (`layerUnknown`, `layerNone`), and the connection's
  errors.
- `./authorization`: the host's routes before the socket (its descriptor, a
  socket ticket for a bearer pass, the socket URL a ticket opens).
- `./rpc`: the session (`RpcSession`, `RpcSessionFactory`), requests and
  subscriptions over the supervisor's current session (`request`,
  `subscribe`, `subscribeDynamicWithInput`), and the wire beside the thread's
  (`hostWire.ts`: `ConversationRpcGroup`, `HostConfig`, the ticket's shapes).
- `./state/thread`: `followThread`, a thread followed on every session from
  its last sequence; `./state/thread-stream`, t3's reducer of a thread's
  stream (`applyThreadStreamItem`, re-exported from
  `@consola/conversation/orchestrationV2Projection`, where it moved in 42.55,
  CON-223) and its history pages (`applyThreadHistoryPage`), which a stored
  record is folded with too.
- `./state/conversation`: a conversation from either source, the host or its
  stored record (`openLiveConversation`, `openStoredConversation`, below), the
  port it reads the record through (`ConversationRecordSource`, answering
  `ConversationRecordAnswer`), its errors (`ConversationRecordReadError`,
  `ConversationEndedError`), `foldConversationRecord` and the switch's rule
  (`withSealedRecord`).
- `./state/thread-queue`: what may join the turn under way (`deriveThreadQueueSteering`, t3's
  `threadWorkflows.ts`): a message being written, and what Send now does for each queued one. One
  rule is Consola's: nothing joins a turn that waits on the person, where t3's composer declined
  the approval.
- `./operations`: the thread's commands (`startThreadTurn`,
  `interruptThreadTurn`, approvals and user input, the queue, checkpoints),
  `resendAfterSocketLoss`, an attachment's upload (`uploadAttachment`,
  `uploadMessageAttachments`, "Attachments" below); and a composer's commands
  as data (`ComposerCommand`: a message, a stop, an approval's answer, a
  question's answers, letting the queue a stop held go, `resume-queue`
  (`queue.resume`, or `queued-run.start` with a `runId`), sending a
  queued message into the turn under way, `send-queued-now`
  (`queued-message.promote-to-steer`), removing a queued message, `remove-queued-message` (`queued-run.cancel`), and changing
  the thread's access mode, `set-runtime-mode` (`thread.runtime-mode.set`,
  which only the desktop's machine host offers)), which
  `@consola/conversation-ui`'s composer names by type alone
  (this module reaches the socket client) and the app runs with
  `composerCommand`, through `Conversation.command`. The composer names every
  `commandId` itself, so its retry sends the same command again. A side
  chat's start and the removal of an unused one are t3's `forkSideChat` and
  `deleteThread` (`onlyIfUnused`). A first message that asks for a worktree
  (`StartThreadTurnInput.workspace`, a `ConversationWorkspaceStart`,
  `@consola/conversation/worktrees`; needs the host's `worktrees`
  capability) is sent as the orchestration's deferred start, `dispatchMode:
  { type: 'defer_start', workspaceStrategy }`, whatever its `dispatchMode`
  says, and with no delivery intent, which on a thread with no active run
  would start it at once: its run waits `preparing` while the host makes the
  worktree.
- `./operations/attachment-read`: `readAttachmentImage`, an image a message
  carries, read whole from the host a chunk at a time
  (`@consola/conversation/attachmentRead`), each chunk asked again after a lost
  socket. It fails for an image the host does not have, one that is not the
  size its message says, and a host that does not offer reads.
- `./operations/side-chat` (CON-262): `/side` and `/btw` as t3's chat's
  `useSideChat` ran them, without its atoms (`startSideChat`): fork the
  session's thread at its last settled point into a thread titled "Side chat",
  follow it until the host has served it (`SIDE_CHAT_ARRIVAL_WAIT`, 15 s), set
  its access mode to the parent composer's where the fork's differs, and start
  its first turn with the message on the parent's model; a step that fails
  after the fork removes the empty side chat it left (`deleteThread`,
  `onlyIfUnused`, so one that got its message stays), and the start answers
  why in the host's words or t3's (`SIDE_CHAT_WORDS`). It never fails.
  `makeSideChatStarter` lets one start run at a time: one asked for meanwhile
  answers `{ started: false, reason: null }`, as t3's started nothing and said
  nothing. The app runs it through its conversation, as it runs a composer's
  commands.
- `./state/side-chats` (CON-262): `followSideChats`, the session's side chats
  as its host lists them (`sideChats.subscribe`, Consola's own,
  `@consola/conversation/sideChats`), followed on every session: t3's client
  found them in its shell, which a session's host no longer serves. A side
  chat's thread is followed as the session's is, `followThread(threadId)`
  over the same connection. So is a subagent's (its `childThreadId`), on a host
  that says `subagentThreads`, which lets it be read and refuses every command
  to it. It has no runs: `./state/thread-execution`'s
  `deriveProviderSubagentStatus` says how it stands. Claude says one ended a
  moment before its answer reaches its thread.
  over the same connection.
- `./state/running`: what the session's agent has running. `runningServers`
  follows its local servers (the host reads the machine only meanwhile),
  `stopRunningServer` and `stopRunningCommand` stop one, and
  `runningCommandsOf` is `@consola/conversation/runningCommands`'.
- `./state/item-source`: what a row reads once the person opens it, and not
  before. `readTurnItem` reads the item whole. `followCommandOutput` follows a
  command's output as it runs and ends with its final output; on a new
  connection the host sends what it holds again. `readTurnItemImage` reads one
  image of an item, or undefined when there is none to show. A host too old for
  a method is said in words, or is no image. `makeItemSource` puts the three
  together as promises over the app's conversation and runtime. Its shape is
  `@consola/conversation-ui`'s `ConversationItemSource`, which the app hands to
  the view:

  ```ts
  makeItemSource(
    { conversation, run: (effect, options) => runtime.runPromise(effect, options) },
    { commandOutput: capabilities?.commandOutputStreaming === true },
  );
  ```

  A follow stops when the view calls what it was answered, when the app closes
  its runtime, and when the session ends (it then says so, in the
  conversation's words).
- `./state/worktree-setup`: `followWorktreeSetup(threadId, projections)`,
  the worktree a first message's run waits on as its host reports it
  (`worktrees.subscribeSetup`, Consola's own,
  `@consola/conversation/worktrees`): `worktreeSetup`, the setup's snapshot
  (its stages, phase and error) or null. It asks the host only while the
  thread has a run `preparing` (`preparesWorktree`, read from `projections`,
  a `Conversation`'s) or a snapshot is still held (a finished or failed
  setup, which the host keeps for half a minute, then lets go), and only of a
  session whose host offers worktrees (`hostOffersWorktrees`, its config's
  `worktrees` capability): the subscription's input is asked of each session
  first, and one with no worktrees never answers it, so nothing is sent
  there. A session that ends keeps the snapshot for the next one; a session
  with no worktrees drops it; a value of a session the supervisor has
  replaced is dropped.
- `./operations/worktree-setup`: `worktreeSetupAction(threadId, action)`, the
  setup card's actions (`worktrees.setupAction`: `cancel`, `retry`,
  `current-checkout`), answered with whether the host applied it and why not
  in words (`WorktreeSetupActionResult`). Sent once, never again after a lost
  socket, within 30 seconds; a host that does not make worktrees answers
  `applied: false` in words, never as its defect. The app runs it through its
  conversation, as it runs a composer's commands.
- `./work-log/*`, `./state/turn-item-presentation`,
  `./state/pending-user-input`, `./state/thread-execution` (a turn's
  execution rows, its status and its limits), `./state/subagent-display`,
  `./state/subagent-runtime`, `./state/thread-subagents` (a thread's
  subagents as a list draws them: one per thread, the newest turn's first),
  `./state/command-output` (a command's output
  folded as a terminal shows it), `./user-message` (a sent message's file
  cards and context chips, and who it is drawn as from: an MCP app's message,
  `context.app`, as its app's, never the person's), `./state/models` (the thread structure and run
  summary types), `./consolaToolSummary`: the presentation helpers a view draws a
  timeline with. Of the work log's: `./work-log/entry` (an item as a log entry
  and what its row says; `isCommandDescription`, the one rule for whether a
  command's title is the agent's description of it), `./work-log/command-summary`
  (a command without its leading `cd`, and short paths), `./work-log/turn` (the
  turn under way and how long a run took), `./shared/terminal-output` (a
  terminal's text as coloured spans) and `./shared/duration`.
- `./state/composer-dispatch` (what a composer's text asks for: a message,
  `/clear`, a side chat, usage limits, Codex feedback) and
  `./composer-model-mentions` (`@` model mentions, ranked as t3's model
  picker ranks them): the composer's helpers.
- The composer's menus (CON-262), as t3's chat had them: `./composer-menu`
  (the word under the caret, `detectComposerTrigger`; what the `/`, `$` and
  `@` menus list, `composerMenu`, with t3's scores, labels and words; what a
  pick puts in the text, `composerPick`; the highlight's moves), pure, which
  `@consola/conversation-ui`'s composer draws; `./provider-skills` (t3's
  skill filters, a skill's source, the folder's commands and skills read from
  a provider's snapshot, and the plan its refresh runs by);
  `./state/composer-catalog` (`makeSessionComposerCatalog`, the session
  folder's commands and skills kept fresh as t3 kept them: a scan on the
  thread's own instance when the folder's snapshot is missing or stale, none
  repeated inside its TTL, a 10 s cooldown after a failed one, three tries at
  most; and `searchComposerPaths`, the `@` menu's search, 120 ms after the
  query, 80 entries, the query trimmed and cut to 256 characters, an empty one
  asked too), which the app runs and hands the composer as values and
  callbacks, since they reach the socket client; and
  `./shared/composer-inline-tokens`, `./shared/inline-skills` (the `$skill`
  and file-link tokens a message holds, which the composer and a sent message
  draw as chips).
- `./mcp-apps` (`mcpApps/host.ts`, t3's postMessage bridge to an app's frame,
  and `decideMcpAppToolCall`: an app's tool call is refused when its host says
  the app may not call it, runs when the tool is marked read-only, and asks the
  person first otherwise), `./mcp-apps/document-link` (`mcpApps/documentLink.ts`,
  t3's link between the bridge and the frame: a message counts only when its
  `source` is the frame's own window, the frame's first message must hand over
  its document's private port, every answer goes over that port alone, a
  later message is delivered only once the document that holds the port
  confirms it, the link ends when that document says over its port that it
  left its page, and `confirmDocument` asks it whether it is still there, for
  the frame to stop an app whose document does not answer after a load; the
  module keeps no timer) and `./state/mcp-apps` (the app's tool calls, resource reads and
  model context, as effects over the session; `drawnCall`, the row that drew
  the app read whole, since the thread's projection leaves the tool's result
  out; `sendAppMessage`, an app's
  `ui/message` sent as the app's, `context.app`, never as the person's, and
  refused when it reads as a command; and `McpAppCommand`, the same as data,
  which a view that may not load the socket client names by type and the app
  runs with `mcpAppCommand`, as a composer's commands run).
- `./provider-clients`: the harnesses' labels and icons, a registry built
  from each harness's own `client` subpath (`makeProviderClientRegistry`),
  never a list of this package's.
- `./errors`: error text (`errorDisplayMessage`, the marked sentences), log
  attributes that leak nothing.

## How it connects

The app provides the machine: `Socket.WebSocketConstructor` (a page's
`WebSocket`; Node's global in the tests) and `HttpClient.HttpClient` (a page's
`fetch`) for the WebSocket driver, or the ports for the MessagePort driver,
and `SecureRandom` (a command's id) and the runtime's clock. The client itself
names none of them (the boundary, below).

`HostConnection.layerWebSocket({ httpBaseUrl, gateway, pass })` is the driver
for a host at an address, the session gateway's for the session (cloud-web's
case, `gateway: true`) or a sandbox's own:

- **The address** is checked before anything is sent (`connection/address.ts`):
  an origin over `https:`, or `http:` on loopback alone (`localhost` and every
  `*.localhost` name, `127.0.0.0/8`, `[::1]`), since the pass travels as a
  request header and plain HTTP elsewhere would carry it in clear. An address
  with a path, a query, a fragment or user info, and a socket's `ws:` or `wss:`
  one, is refused rather than cut down. With `gateway`, the host name's first
  label must be the target's session id, a dash and a 20-hex tag, under at
  least one more label, as the gateway reads it (its `domain/sessionHost.ts`);
  whether the tag is the API's is the gateway's to say. A refusal is a blocked
  connection (`configuration`) that asks the app for no pass, and its sentence
  names the host by its label, never the address, which may carry a
  credential.
- **Each attempt** reads the host's descriptor with no pass (`GET
  /.well-known/consola/environment`: a host that serves another session, or another
  orchestration protocol, is refused before any pass is sent), asks for a
  socket ticket with the pass (`POST /api/auth/websocket-ticket/rpc`,
  `Authorization: Bearer`), and opens `/ws` with the ticket alone (`wsTicket`),
  the orchestration protocol and the frame-parts flag.
- **The pass** (`connection/pass.ts`) comes from `pass`, the app's provider, an
  effect that fetches a fresh one (cloud-web: cloud-api's pass route; its
  failure is the attempt's, transient or blocked as the app words it). The
  client holds it in memory, as a `Redacted` value, and asks again only when
  it is due for renewal or refused. Its renewal is timed by its own claims,
  `exp - iat` (both the signer's clock, so a page whose clock is off renews on
  time), counted from when the provider answered: `RENEW_BEFORE_EXPIRY_MS` (30
  s) before it runs out, or a quarter of its life for a pass under two
  minutes, but never sooner than `RENEW_NO_SOONER_THAN_MS` (5 s) after its
  session opened, so a provider of one-second passes cannot make the client
  reconnect as fast as a connection completes (such a pass runs out first, and
  the host's close is a lost session, retried with backoff). A renewal the
  provider fails, or answers with the same pass, is tried again after 1, 2, 4
  and then every 8 seconds while a try lands `RENEWAL_STOPS_BEFORE_EXPIRY_MS`
  (3 s) before the pass runs out, so one blip is not a dropped socket. Once
  the new pass is in hand the lease's `renewed` ends, and the
  supervisor replaces the session with one opened on it, as it replaces a
  silent socket (at once, no failure, the retry ladder reset), before the host
  would close the old one at its pass's `exp` (`4401`); the thread follows on
  from its last sequence. A renewal still failing when the tries run out
  (logged once, with no pass) leaves the socket to the host, and the reconnect
  asks again. A pass whose `iat` and `exp` cannot be read is kept until
  refused. The swap closes the old socket before the new one opens: a command
  in flight then that is not resent by its `commandId` fails, and the view
  says `reconnecting` once per pass life (CON-194's notes hold the
  follow-up).
- **A refused ticket** (`401`) asks the provider once more, in the same
  attempt, and tries the ticket again with its answer; a second refusal, or the
  same pass handed back, is a blocked connection, which waits, with no attempt
  of its own, until `retryNow`, a wake-up (`Wakeups`) or a network change
  (`Connectivity`), and then asks the provider again (a refused pass is never
  reused).
- **Where the pass goes:** only into the ticket request's `Authorization`
  header. It is in no URL, log line, error, span attribute or storage; the
  ticket request runs with `authorization` among `Headers.CurrentRedactedNames`
  whatever the app's list says, so an app that traces request headers sees
  `<redacted>`, and a request that failed is never kept as an error's cause
  (`RemoteEnvironmentAuthFetchError` keeps what went wrong beneath the HTTP
  client, never its error, which holds the request and its headers).

Neither the descriptor's label nor its id reaches Consola's sentences (both
are the host's to choose): a sentence names the host by the target's label.

`MessagePortConnection.layer({ port })` (`connection/messagePort.ts`, 42.26,
CON-194) is the driver for a host the app relays a port to: the desktop's
renderer, whose main owns the machine host's Unix socket (42.37, CON-205).
Main decides who may connect, so there is no pass, no ticket and no address:

- **Each attempt** asks `port`, the app's provider, for a new port (its
  failure is the attempt's, as a pass provider's is). The ask is
  interruptible, so a provider that never answers (main restarting the host)
  holds up neither the attempt's setup timeout nor Retry, Disconnect or the
  supervisor's scope closing; a port that arrives after its ask was
  interrupted is the provider's to close. Main opens the host's
  RPC socket for it (with the client's orchestration protocol and
  `frameParts=1`) and hands over one end of a `MessageChannel`, relaying every
  frame both ways as one message, a string, unchanged. The host's first config
  must carry the target's environment id, or the attempt is refused (the
  session's check, worded for a port: there is no address to name). That
  catches a port wired to the wrong host and nothing more: on the machine
  host, which serves many sessions, the id names the host rather than a
  conversation, and it is no secret, so who answers on the port is main's to
  decide. The target is `local`, so an offline report never parks it.
- **A port carries one session.** The attempt's scope closes it, and the
  session's end does: main closes the host's socket behind it. Main closing
  its end (the host's socket closed, the host restarted) fires the port's
  `close` (Electron's renderer and Node fire it on both ends; a page's port
  without it is left to the session's ping), and `messageerror` or a message
  that is no frame closes it too; either way the supervisor asks for another
  port, and the thread follows on from its last sequence and a message lost
  with the port is resent by its `commandId`, as over a WebSocket.
- **No credential, no route:** the lease has no `renewed`, and `checkHost`
  answers `unchecked`, so a quiet port is left to the ping.
- **Frames:** a port has no cap of its own, so the driver holds the wire's,
  `SOCKET_FRAME_MAX_BYTES` (`@consola/conversation/socketFrameParts`, 16 MiB,
  the session gateway's cap, which `connection/messagePort.test.ts` holds
  equal), measured as UTF-8 (`socketFrameFits`): a frame over it, either way,
  is refused, never posted or read, the port is closed with `1009` as the
  gateway closes a socket, and a warning names the direction and the limit
  (never the frame). A refused message is resent at most twice
  (`MAX_LOST_TRANSPORT_RESENDS`), as through the gateway. A host's long frame
  comes as parts, each its own message far under the cap, which the session
  joins as over a WebSocket, up to the joined frame's bound (below); main
  relays them as they come and caps what it relays with the same constant.
- The client names no `MessagePort` and makes no channel: the port is read
  through `HostPort`, the part of one the driver uses, which a page's port,
  Electron's renderer's and Node's all are.

The session is t3's (`rpc/session.ts`): ready once the host's config
subscription sends its first snapshot, ended when that subscription ends,
pinged, with its frames counted (a socket that goes quiet while its host
answers is replaced). It joins the parts a host sends a long frame in
(`frameParts=1`: a frame over 48 KiB comes as `\u001e`-marked parts,
`@consola/conversation/socketFrameParts`) before RpcClient reads it, each
held-back part counted as a frame, so a large snapshot arriving slowly keeps
the socket alive. A joined frame is bounded, whatever the transport, at
`SOCKET_JOINED_FRAME_MAX_BYTES` (64 MiB, above one frame's 16 MiB, since a long
thread's snapshot can join larger): parts that would join past it are dropped
as they come and the socket fails (close `1009`), so a host that keeps sending
parts cannot fill the page's memory; the session ends and the supervisor
connects again. It speaks `ConversationRpcGroup`:
`@consola/conversation`'s `WsThreadRpcGroup`, two of t3's session methods
(`subscribeServerConfig`, `server.probe`) and the two the composer's menus read
(`server.refreshProviders` for the session folder's snapshot,
`projects.searchEntries` for its files: CON-262), with Consola's own upload, its
reads of an attached image (`attachments.read`) and of an item's image
(`turnItems.readImage`), the session's side chats (`sideChats.subscribe`,
CON-262), what its agent has running (`running.*`) and a worktree's setup
(`worktrees.subscribeSetup`, `worktrees.setupAction`) merged beside them,
declared in `rpc/hostWire.ts` with
t3's tags, payloads and errors and read as far as a conversation reads them
(the host's environment and the capabilities a view reads of it, `freshContext`,
`commandOutputStreaming`, `sideChats`, `subagentThreads` and `worktrees`, its
folder, its providers, its clock: Effect's structs ignore the rest of t3's
`ServerConfig`).

`followThread(threadId)` subscribes to `orchestration.subscribeThread` with
`afterSequence` once it holds a projection (a snapshot first), applies each
stream item with t3's reducer, and marks the thread `live` at the host's
completion marker; an unreadable chunk asks for a snapshot next. Once the
supervisor's session is gone the thread is `reconnecting` (its projection
kept) until the next session subscribes again. `followThread(threadId, {
retain })` keeps only what `retain` answers of each projection an item makes,
and applies the next item to that: a follower that reads a few facts rather
than drawing the thread (desktop main's) keeps a few entities, not every turn.
The reducer upserts each entity whole, so a dropped one comes back with its
next update. A host serves
its thread's live methods and no reads besides (no `getThreadProjection`), so a
command that looks at the thread first takes the projection the client
follows.

## Attachments

A message's attachments go up before the message, never inside its frame
(`@consola/conversation`'s `AGENTS.md`, "An attachment's upload"; CON-232).
`StartThreadTurnInput.message.attachments` takes what the host already stores
(`ChatAttachment`) and files to upload (`AttachmentToUpload`: what the file
is, the `uploadId` the caller made, and `read(offset, length)`, so a large
file is read a chunk at a time, never held whole: a page's
`file.slice(...).arrayBuffer()`).

- **Refused before anything is sent.** `startThreadTurn` checks every
  attachment first (`attachmentsRefusal`): a file too large, images too large
  together, more than a message carries in all (128 MiB), an empty one. The
  host judges the same of what a message names, so a client that skips this
  is refused there instead. The refusal is `AttachmentRefusedError` in words
  ("… is too large to attach: it is 11 MiB, and an image can be at most
  10 MiB."), and nothing is read or sent.
- **Then each upload, in turn** (`uploadAttachment`): a first request with no
  bytes asks how much the host holds, then a chunk at a time from there, each
  through `resendAfterSocketLoss` and within 60 seconds, so a pass renewal's
  socket swap mid-upload goes on from where the host got to. A file whose
  bytes changed size meanwhile is refused; a host that does not offer uploads
  (an older bundle) is said in words, never as its defect. The message then
  names what the host stored, and a message sent again with the same
  `uploadId`s uploads nothing twice.
- The same path runs over every transport the client has: through the
  session gateway with the session's pass, and over a relayed port.

## A live session, then its record

A cloud session is live while its sandbox runs, and readable afterwards from
the record cloud-api keeps (`packages/conversation/AGENTS.md` and
`apps/cloud-api/AGENTS.md`, "An ended session's record"). A view should not
care which, so `state/conversation.ts` (42.27, CON-195) gives it one
`Conversation` either way: a `state` (`ConversationState`) whose `stream` is
the projection to draw, `projections`, `command`, `ended`, `readRecordNow`
and `followAgain`.

- **Two ways in.** `openLiveConversation(threadId, { source })` follows the
  session on the supervisor's sessions (`followThread`), and the projection is
  the host's. `openStoredConversation(threadId, { source, endedAt })` has no
  host and no pass: it reads the record alone.
- **The record comes through a port.** `source.read` is the app's own call to
  the record route (cloud-web's typed client for `getCloudSessionRecord`),
  answering `ConversationRecordAnswer`, which is the route's
  `CloudSessionRecord` (`none`, `copying`, `sealed`, `unreadable`) with the
  record left unread (`record: unknown`). So the client never names
  cloud-api, and the app hands its typed client's answer in as it is: a change
  to the route's answer the port does not take fails the app's typecheck. A
  read that gets no answer fails with `ConversationRecordReadError`, in the
  app's words; a defect is shown as the client's own sentence, never its text.
- **When it is read.** Never while the session runs. The app says the session
  ended (`ended`, once its session poll reads it ended; without that call the
  record is never read); from then on the conversation takes no command, its
  supervisor disconnects (there is no host left: no attempt is made, so no
  pass is asked for), and the record is read at once, then every `interval`
  (5 s, `RECORD_READ_INTERVAL`) while it answers `none` or `copying`, until
  `grace` (5 minutes, `RECORD_READ_GRACE`) after the end. Either can outlast
  it (no batch was ever kept, or the copy was not sealed in time), so past
  the grace the reads stop and the record is `never-kept`; a read that
  keeps failing then is `unavailable`. A read that takes longer than
  `readTimeout` (30 s, `RECORD_READ_TIMEOUT`) fails, so a stalled request
  holds neither the reads past the grace nor a person's Retry
  (`readRecordNow`, which reads again at once). A `sealed` or `unreadable`
  answer never changes, and is read once.
- **The grace is on the client's clock.** A browser's clock can be minutes off
  the server's, so it is never compared with a time cloud-api wrote. For a
  live conversation it runs from the moment of `ended`. A stored one has only
  the server's `endedAt`, so it runs from that, but never from later than the
  client's now (`min(endedAt, now)`): a clock behind the server's never
  stretches the reads, and one ahead of it shortens them by the difference,
  so a page opened long after the end reads once.
- **The switch.** A sealed record is read with `conversation`'s
  `readConversationRecord` (which never throws), checked to be this thread's,
  and folded as the stream a client joining at the thread's creation would
  have read (`conversationRecordStream`), with the reducer the live stream is
  folded with (`foldConversationRecord`). It replaces what was seen live
  (`withSealedRecord`) once it holds at least as much (its last sequence is at
  least the live one's), which a whole record of a session followed to its end
  always does. The projection is then the same when the live view held the
  whole thread (`conversation.test.ts`), plus what the thread stored after the
  page let its host go (a session host's stop: its provider session stopped,
  and a turn it cut off cancelled); a page that joined a long thread
  mid-way holds a window of it (`partial`, a `historyCursor` to older turns),
  and the record holds all of it, so at the switch the older turns appear and
  there is no older history left to load. A record's events are always its
  thread's first, so a cut-off record that holds less leaves what was seen in
  place (`projectionFrom` says which is shown). A fold that throws on what the
  host wrote makes the record `unreadable`, never the page.
- **Never an empty conversation.** `record` says where the record stands:
  `not-read` (live), `waiting` (its last answer, and the last read's error),
  `never-kept` (`none` or `copying` past the grace), `unavailable`,
  `unreadable` (by `consola`, the route's reason, or by the `reader`, which
  names the field), or `sealed`, with `cutOff` (`copy-fell-behind`,
  `too-large`, `unfinished`, or null for a whole record), `sealedBy`,
  `refusal`, its times, the app documents it names, and the ones left out
  (`droppedAppDocuments`, each `by` the `sealer`, at its place among the
  documents the copy named, or this client's `reader`, at its place in the
  record). The words a page shows for each are the app's (cloud-web's
  `domain/sessionChat.ts`, `recordNoticeOf`, 42.32, CON-200).
- **A thread the host refuses says why.** While live, `error` is the host's
  words for a thread it refused (`thread` is `failed`, the follower's
  `ConversationThreadState.error`), null otherwise and once ended; a view
  hands it to `conversation-ui`'s timeline. The follower cannot retry that by
  itself, so `followAgain` (a person's Try again) subscribes again on the
  session there is (`ConversationThread.resubscribe`), and does nothing once
  the session has ended.
- **No command once ended.** `command(effect)` runs one of `./operations`'
  commands on the session's host while the conversation is `live`, and
  otherwise fails with `ConversationEndedError` ("This session has ended: its
  conversation can be read, but it takes no more messages.") and sends
  nothing. Views send every command through it.

## Where each file came from

From `client-runtime` at t3's c1bc3845, edited where they reached what the
fork drops or what a browser bundle may not hold:

- **Kept, with their tests:** `mcpApps/host.ts` (edited by 42.42, CON-210: it
  names itself `consola`, offers downloads only when it is handed a
  `downloadFile`, and holds `decideMcpAppToolCall`), `work-log/` (`commandLabel`,
  `itemDetail`, `presentation`, `scrollAnchor`, `consolaToolSentences`,
  `toolPresentation`, `userInput`), `consolaToolSummary.ts`, `providerClients.ts`,
  `state/threadStream.ts` (its history pages; its fold moved, below),
  `state/threadHistoryMerge.ts`, `state/pendingUserInput.ts`,
  `state/turnItemPresentation.ts`, `state/orchestrationV2TestFixtures.ts`,
  `state/threadExecution.ts`, `state/subagentDisplay.ts`,
  `state/subagentRuntime.ts`, `state/composerDispatch.ts`,
  `state/commandOutput.ts`, `userMessage.ts`, `composerModelMentions.ts` and
  `modelSearch.ts`, with the pieces of `state/models.ts` and
  `state/threadFeedback.ts` they read (the types and `threadRuntimeIsActive`;
  `parseCodexFeedbackCommand`),
  `errors/` (`translatable`, `safeLog`, `network`, `errorTrace`),
  `connection/connectivity.ts`, `connection/wakeups.ts`,
  `connection/compatibility.ts`.
- **Cut down to one host:** `connection/supervisor.ts` (t3's reconnect loop,
  probes and silent-socket check, without a catalog entry's routes, the better
  route, learned and refused routes, the relay's tracing and account changes,
  and the device's approval wait), `connection/model.ts` (one target kind),
  `rpc/session.ts` (over a socket its driver hands in; the config read as
  `hostWire.ts` reads it; no server clock), `rpc/client.ts` (the
  conversation's methods; no client-side scope guard or activity observers),
  `authorization/remote.ts` (a bearer ticket over `HttpClient`, no DPoP,
  relay or pairing), `operations/commands.ts` (the thread's commands; the
  sidebar's and projects' left behind, and t3's attachment uploads, whose
  place Consola's own upload takes) and `state/mcpApps.ts` (effects, not
  atoms).
- **New:** `connection/driver.ts` (the seam, from t3's driver's interface),
  `connection/host.ts` (the WebSocket driver, from t3's resolver's bearer
  path), `connection/address.ts` and `connection/pass.ts` (42.25, Consola's:
  the address rules and the pass's keeper), `connection/messagePort.ts`
  (42.26, Consola's: the MessagePort driver), `connection/errors.ts` (the few
  t3's errors the path names),
  `rpc/hostWire.ts`, `state/thread.ts` (the follower, from t3's
  `state/threads.ts`' `followThread`), `state/conversation.ts` (a live
  session, then its record; Consola's own, 42.27),
  `work-log/changeRequestLabel.ts` (a pull request tool's label, keyed
  without t3's source-control registry), `work-log/entry.ts` (t3's web app's
  `projectedWorkEntry` and row labels, with Consola's label for a command, a
  thought and an edit), `work-log/commandSummary.ts` and `work-log/turn.ts`
  (Consola's),
  `mcpApps/documentLink.ts` (42.42: t3's web app's `mcpAppDocumentLink.ts`,
  the page's origin handed in so it names no global),
  `i18n.ts`, `operations/sideChat.ts` and `state/sideChats.ts` (CON-262,
  Consola's: t3's `useSideChat` without its atoms, and the host's list of a
  session's side chats), `state/itemSource.ts` (what an opened row reads),
  `state/threadSubagents.ts` (a thread's subagents, Consola's, over t3's
  `selectLatestSubagentsByChildThread`), `operations/worktreeSetup.ts` and
  `state/worktreeSetup.ts` (Consola's: a conversation's own worktree, its
  setup card's actions and its setup followed), and
  the tests: `itemSource.test.ts` (a command followed on a replay host while it
  runs, then read whole), `state/itemSource.test.ts` (each read, and each way a
  follow stops), `state/worktreeSetup.test.ts` (the setup followed while a run
  prepares and held to its end, nothing asked of a host or a session with no
  worktrees, followed again on the next session, and the card's actions),
  `conversation.test.ts` (the client against a
  host's replay session, below), `sideChat.test.ts` (a side chat started on a
  replay host with its message and listed, one start at a time, a failed start's
  empty side chat removed, a fork of another thread refused), `subagentThread.test.ts` (a
  subagent's thread followed on a replay host from its task to its answer, read and never
  written), `conversationPort.test.ts` (the same over a
  relayed port, with `testing/portRelay.ts`), `state/conversation.test.ts` (a
  stored record's every state, on the test clock), `state/thread.test.ts`
  (`followThread`'s `retain`), `gateway.test.ts` (through
  the session gateway, below), `connection/messagePort.test.ts`,
  `connection/host.test.ts`, `connection/pass.test.ts` and
  `connection/address.test.ts` (the driver's pass and address, on the test
  clock, with `testing/fakePass.ts`), `rpc/hostWire.test.ts` (the host's own
  answers read with `hostWire.ts`'s schemas), `i18n.test.ts`,
  `boundary.test.ts`. The cut-down files keep t3's tests for what they keep
  (`connection/supervisor.test.ts`, `rpc/session.test.ts`,
  `rpc/client.test.ts`, `operations/commands.test.ts`), adapted to the
  driver seam and a socket handed in.
- **From `shared`, copied** (`src/shared/`): `commandOutput.ts`,
  `orchestrationV2PendingBackgroundWork.ts` with its test, `formatTokens`
  (`usageFormat.ts`), a context chip's display text
  (`composerContextDisplay.ts`), `terminalOutput.ts` with its test (the fold
  `state/commandOutput.ts` reads, with `get-east-asian-width`'s wide ranges
  inlined, MIT), and the few functions the forked modules read of
  `composerTrigger`, `usageLimits`, `composerContextReferences` (which counts a
  reference inside a code fence too: t3 skips those with remark, which a browser
  bundle of this package may not hold), `filePreview`, `image`, `searchRanking`,
  `path` and `orchestrationTimingCopy`, each saying in its header what it leaves
  out. For the composer's menus (CON-262), whole: `composerTrigger.ts`,
  `searchRanking.ts`, `composerInlineTokens.ts` and `inlineSkills.ts`, with
  their tests (less the cases that read formulas or a link's label with
  remark, which this package does not hold), and `markdownFileLinks.ts`
  (`parseMarkdownFileLink` with what it reads of `markdownLinks.ts`,
  `fileLinks.ts` and `path.ts`). From `client-runtime`, `providerSkills.ts`
  with its tests, its refresh atom family turned into the plan it decided by,
  which `state/composerCatalog.ts` runs (its tests are the atom's, on the test
  clock); from t3's web app, `composerMenu.ts` (`composer-logic.ts`'s trigger
  helpers, `composerSlashCommandSearch.ts`, `providerSkillSearch.ts`,
  `composerMenuHighlight.ts` and the `/`, `$` and `@` branches of
  `useComposerMenuItems.ts` and `ChatComposer.tsx`'s pick), with tests of its
  own. `Date.parse`, a machine global here, gives way to `DateTime.make` in
  `state/threadExecution.ts`. The `dynamic_tool` case of `turnItemOutputText`
  moved to `@consola/harness-core/shared/toolOutputText` instead, so
  `@consola/harness-pi`'s adapter test reads the same copy.
- **Moved to `@consola/conversation`** (42.55, CON-223, its
  `orchestrationV2Projection` entry): `state/orchestrationV2Projection.ts`
  with its test, `state/threadPullRequestLink.ts` (a link update keyed
  without t3's source-control registry, which was new here) and
  `state/threadStream.ts`'s fold (`applyThreadStreamItem`,
  `initialThreadStreamState`, `ThreadStreamState`), which `state/threadStream.ts`
  re-exports. The orchestration's and the host's tests fold with them, and
  neither may depend on this package, which devDepends on the host.
- **gt-i18n** gives way to `i18n.ts`: `msg` with values formats an English ICU
  sentence at once (arguments, `plural`, `select`; a plural's `#` and a `number`
  argument with English digit grouping, as ICU writes them); with none it keeps
  the sentence as a template a resolver fills in (`resolve(sentence, values)`,
  as t3's tool sentences are read). Consola does not translate its
  conversations, and gt-i18n reaches General Translation's SDK.
- **Left behind**, with what only they reached of `contracts`, `shared` and
  the source-control packages: `device/`, `voice-input/`, `relay/`,
  `preview/`, `zip/`, `workflows.ts`, `state/connectMcpApproval.ts` (T3
  Connect), the connection registry, catalog, onboarding, profile and
  credential stores, the platform's caches and persistence, the shell and
  sidebar state (thread lists, search, sort, families, triage, inbox),
  `composerThreadItems.ts` (it ranks other threads from the sidebar's shells),
  `state/contextWindow.ts` (the context meter and compaction offers: it reads
  `@t3tools/contracts`' server settings, which the client does not import),
  `textPaste.ts` (a big paste becomes a text attachment, which no composer of
  Consola's offers), `modelTraits.ts` (the model picker's reasoning controls,
  written in t3's translated strings, which the client leaves out),
  `work-log/embeddedScripts.ts` (a bash parser and a diff library), the
  viewed-image asset (the host serves no asset route), `clock.ts` (a React
  render clock), and the pull request, issue, review and source-control
  helpers only t3's views use.
- **Changed:** every Effect key starts with `@consola/conversation-client/`
  (t3's with `@t3tools/client-runtime/`). 42.51 (CON-219) gave t3's
  other names in it Consola's (`consolaToolSummary.ts`, `work-log/consolaToolSentences.ts`,
  `summarizeConsolaToolCalls`, …), and the descriptor's route is Consola's
  (`/.well-known/consola/environment`). What keeps t3's name keeps it for a
  reason (root `AGENTS.md`, "The packages forked out of t3code"): the MCP
  tools' names it presents (`t3_thread_send`, …) and the wire's field names.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- among packages, a source file imports only `@consola/conversation` (any
  entry), `@consola/harness-core`'s root, `client`, `modelShortName` and
  `shared/…`, each harness's `client` and `settings`, and the modules of
  `effect` in `EFFECT_MODULES` (of `Socket`, `SecureRandom`, `DateTime`,
  `HttpClient`, `Headers`, `RpcClient` and `RpcSerialization`, only the
  members listed):
  no `@t3tools/*`, no other `@consola/*`, no `server/` or `testing` entry, no
  Node builtin, no SDK;
- it names no global that reaches the machine (`MACHINE_GLOBALS`: the list
  `conversation`'s test keeps, and what else reaches the network or another
  page, `Image`, `RTCPeerConnection`, `WebTransport`, `open`, `postMessage`,
  `BroadcastChannel`, `MessageChannel` and `MessagePort`: the MessagePort
  driver reads the port it is handed through its own `HostPort`); `mcpApps/host.ts` keeps its one timer
  (`TIMER_FILES`), as it runs in the page beside its frame, and posts only
  through the frame it is handed. A local named like a global reads as that
  global, so name it otherwise;
- every entry point is walked, and what it reaches keeps the rule and holds no
  test code;
- every Effect key starts with `@consola/conversation-client/`;
- `package.json` is MIT and depends on the wire, harness-core, the harnesses
  and `effect` alone.

Tests (and `src/testing/`) may reach the machine and import the package's
`devDependencies` (`@consola/host`, whose replay session they start, and
`@consola/session-gateway`, whose gateway `gateway.test.ts` runs), never
`@t3tools/*`.

Every browser build's guard (`browserBundleGuard`, `tools/closed-source-sdks.mjs`)
lets this package through as it stands: it is no harness package, and it reads
harness-core's contract side and the harnesses' client entries alone.

## Tests

```bash
pnpm --filter @consola/conversation-client test        # vp test run
pnpm --filter @consola/conversation-client typecheck   # effect-tsgo tsrs --noEmit
```

The tests run in Node, with `@consola/host`'s setup file (a temporary home, no
CLI variable, a `PATH` of fake CLIs). `conversation.test.ts` starts the host's
own test entry (`testing/replayHost.ts`: `consola-host session --dev`
replaying t3's recorded Claude `simple` fixture, on a machine of its own),
signs in with the pass it prints, probes the session, sends the fixture's
message, follows the thread to its end, then drops the socket (the thread says
`reconnecting`) and follows the thread on the next one from its last sequence;
a second case is handed a wrong pass twice, sees the connection blocked, and
connects once a retry brings the right one; a third is handed a wrong pass
and then the right one, and connects without parking. A fourth follows a session live
to its end (`openLiveConversation`; each of the fixture's last events, the
title and the provider thread gone idle, seen arriving), stops its host, which keeps the session's
thread as an ended session's whole record as it stops (`startReplayHost`'s
`keepRecord`: `CONSOLA_TEST_RECORD_FILE`, read by the host's
`testing/replaySession.ts`, the record made by its `testing/conversationRecord.ts`'
`keptRecord`), sees the supervisor try the host again, says the session ended,
sees the supervisor let the host go and ask for no pass in the seconds after,
sees a message refused, and reads the
record through a played route (`copying` until the host has kept it, then
`sealed`): once the conversation has switched, its projection is the one seen
live, in the wire's JSON, with the thread's end past it that the host stored
as it stopped (its provider session, stopped: the host stops its thread before
it keeps the record), and a conversation opened from the record alone is the
same. With no runner here to copy what the session
host prints (42.23, CON-191), that record is the host's stored events sealed by
the test, as the host's own record tests make it; `@consola/cloud-session-e2e`
reads the one the host printed, through a runner and the app. A fifth follows a
thread the session does not serve: the host refuses it, in words the state
carries (`error`), and `followAgain` has it loaded and refused once more.
`gateway.test.ts` is a
cloud session's path: the session gateway's own code (`startGateway`, its test
API standing in for cloud-api's gateway routes) in front of a replay host
that takes passes signed by a key the test makes (`startReplayHost`'s
`passPublicKeyFile`, no `--dev`), reached at the gateway's address for the
session (`http://<id>-<tag>.sessions.localhost:<port>`, so it runs only where
`*.localhost` resolves to loopback, and says so otherwise) with a provider of
eight-second passes. The host paces the fixture's frames 1.5 s apart
(`startReplayHost`'s `paceMs`, the replay entry's
`CONSOLA_TEST_REPLAY_PACE_MS`), so the turn streams across a socket swap; one
thread is followed across three renewals with no failure or backoff, every
event once and in order (each state's items begin with the last one's, the
sequence never goes back), the message and its answer applied once, and no
pass in either side's logs.
`conversationPort.test.ts` is the desktop's path: the replay host
reached through ports a stand-in for main relays to the host's socket
(`testing/portRelay.ts`: Node's `MessageChannel`, a socket per port with a
ticket for the host's own pass, which the machine host will not need); the
port is dropped mid-turn (the host took the message, the client saw none of
the turn), and on the next port the message is resent by the same `commandId`,
the thread's subscription resumes after the last sequence, and the turn ends,
run once; a second case paces the turn (`paceMs`) and drops the port
mid-stream, once part of the turn has reached the client, and the next port's
subscription resumes after the last sequence applied, every item once and no
message resent. `connection/messagePort.test.ts` plays the host on each channel's
far end: no pass, a long frame's parts joined, a provider that never answers
(the setup timeout, Retry and the scope's close each end the ask, on the test
clock), a new port when one closes or reports `messageerror`, a frame over the
cap (or a message that is no frame) refused from the host and one refused
before it is posted, each closing the port, parts that join past the joined
frame's bound ending the session within seconds, a message over the cap never
reaching a host and resent twice at most, a port carrying one session, and the
wire's cap equal to the gateway's. `rpc/session.test.ts` holds the joined
frame's bound over the WebSocket driver's socket too.
The upload is tested over each: `conversation.test.ts` uploads an image of
three chunks to a replay host, finds it answered again for the same id with
nothing read, and sees one too large, and six 50 MiB files together, refused
with nothing read and no message in the thread; `gateway.test.ts` uploads five chunks through the session
gateway with a pass, more than an HTTP request through the gateway may carry;
`conversationPort.test.ts` uploads over a relayed port.
`connection/host.test.ts` runs the driver under
the supervisor against a fake host on the test clock: renewal timing, a
session replaced no more than every five seconds with one-second passes, a
refused ticket asked again once, parking, every refused address, and no pass
in any error, log line or span. That last case runs as an app that traces
every header and redacts none (`Headers.CurrentRedactedNames` empty), renders
everything in that scope, and also walks the objects the client hands out for
the pass's raw text, so a leaked `Headers` or request is seen however it would
render; dropping the ticket request's forced redaction, or keeping the HTTP
client's error (which holds the request) as an error's cause, fails it.
`state/conversation.test.ts` holds the
switch's rule (a record that holds what was seen, or more, replaces it; one
cut off shorter does not), and plays the
route on Effect's test clock: a live conversation over a supervisor that never
connects (a command runs while live; `ended` disconnects once, and the grace
runs from it wherever the clock is), the reads while a record is not sealed,
the stop past the grace, a server end ahead of the client's clock, a failed,
a dying and a stalled read (a Retry asked meanwhile reads at once), Consola's and the reader's
refusals, every cut-off reason, a record cut off before any event, and the app
documents its sealer and its reader left out. `rpc/hostWire.test.ts` asks a
replay host for its descriptor, a ticket (with its pass and with a wrong one),
its config and its probe, and decodes each answer with `hostWire.ts`'s
schemas, so the wire the client declares for itself cannot drift from the
host's. The typecheck reads the host's test modules, and through them
`@consola/runner-protocol`'s build, which Turborepo builds first.

CI checks it in the per-package matrix (`.github/scripts/ci-scope.mjs`), and
`pnpm test` runs it. Since 42.52 (CON-220), Biome, Oxlint and CodeQL read it
like Consola's own code (`biome.jsonc`, `oxlint.config.mts`,
`.github/workflows/codeql.yml`); the rules t3's code has a backlog of warn in
the forks alone, each with its Linear issue beside it (`oxlint.config.mts`,
`FORKS`).
