# AGENTS.md

This file guides coding agents working in `packages/host` (`@consola/host`).
`CLAUDE.md` imports it with `@AGENTS.md`, so Claude Code reads it too. The
repository's guide is the root `CLAUDE.md`. Paths below are relative to
`packages/host`.

The host runs Consola's agent packages (the orchestration, `@consola/orchestration`,
over the harnesses it registers) for Consola sessions and serves t3's chat RPC to
a browser. It is one package with two programs over one shared core: the session
host, for one session in a sandbox (`src/session/`, `consola-host session`), and
the machine host, for many sessions on a Mac (`src/machine/`, `consola-machine-host`,
42.19, CON-187). Both run the same orchestration, harnesses, guards and conversation
server, and differ only in settings: sessions per process, who may connect,
where the record lives, and what goes out. The shared pool's runner, which
starts the host in each cloud session's sandbox and reads what it prints, is a
package of its own, `@consola/runner` ("The runner", below).

## The rings

Imports point inward only; `src/boundary.test.ts` fails on any that does not.

**The shared core** is the three rings at the top of `src/`, which both programs
build on and which know neither: no core ring reaches `session/` or `machine/`,
and a test says so twice (every case in `LAYERS`, and `the shared core imports
nothing of a program` over the files on disk). What it is: "The shared core",
below.

- `src/core/` holds the pure decisions and the types they speak of: which
  commands a client may send and the ids the host keeps for its own
  (`decideCommand`, `claimsHostId`, `commandPolicy.ts`), what one session is
  (`SessionSpec`: its id, harness, folder and model), the little of MCP
  Consola's MCP server speaks (`mcpProtocol.ts`) and Consola's own app tools,
  their documents and answers (`consolaApps.ts`, `consolaAppDocuments.ts`;
  "Consola's MCP server and its apps"), and a conversation's own worktree's
  rules, names and tools (`worktrees.ts`; "The machine host"). No `node:` builtin, no
  `effect/process`, `ws` or `jose`, and no global that touches the machine
  (`process`, `fetch`, `WebSocket`, timers). It may name
  `@consola/conversation`, `@consola/runner-protocol` and harness-core's
  contract side (below).
- `src/runtime/` holds Effect services over Consola's packages: the thread
  runtime and its composition, the harnesses the host registers, the
  CLI-credentials guard and the stand-ins ("The thread runtime"), and Consola's
  MCP server's credentials and tools (`consolaMcp.ts`, with the checkout's
  changes read with git, `checkoutChanges.ts`), and a conversation's own
  worktree (`worktrees.ts`, `makeWorktreeHost`, which the machine host composes). It may import
  them (by package name, or `@consola/orchestration/<path>.ts` for a module of
  the orchestration, below) and `core/`, never `adapters/`.
- `src/adapters/` is the server the programs share: the RPC server
  (`rpcServer.ts`) and t3's HTTP calls before the socket (`hostHttp.ts`), each
  behind the access its program hands it (`HostAccess`, "The WebSocket
  server"). It may import `core/` and `runtime/`.

**The session host** is `src/session/`, with the same three rings over the
core's (`session/core` may reach `core`, `session/runtime` the core's `core`
and `runtime`, `session/adapters` all three; the pure ring is held to what
`core` is held to):

- `session/core/`: the pass and whether its claims hold (`readPass`,
  `checkPassClaims`, `pass.ts`), which addresses are loopback (`isLoopback`,
  `bind.ts`), when the host is idle (`isIdle`, `idle.ts`: no client, no running
  turn, nothing done for the idle minutes), what it runs (`SessionHostSpec`,
  `sessionHostSpec.ts`: the core's `SessionSpec`, which may be an agent run),
  an agent run's decisions (`agentRun.ts`, `agentRunTools.ts`, and
  `followUp.ts`, a person's follow-up as the orchestrator
  reads it; "Agent runs"), the record's copy on stdout (`recordCopy.ts`:
  which line may go next, and what `record-done` says; "The record"), and the
  sandbox link tool (`sandboxLink.ts`: its listing, its arguments, which port
  may be asked for, its answers; "Consola's MCP server and its apps").
- `session/runtime/`: an agent run (`agentRun.ts`), how the session host
  opens its session (`agentRunSession.ts`: `openSession`, the core's session
  with Consola's MCP server and the run added to it, `SessionHandle`), and the
  sandbox link tool for a session (`sandboxLinks.ts`).
- `session/adapters/`: its server behind a pass (`sessionServer.ts`,
  `listenSessionHost`, over the core's `listenHost`), verifying a pass's
  signature (`passVerifier.ts`), the socket's tickets (`socketTickets.ts`), the
  dev pass (`devPass.ts`), the lines on stdout (`stdoutEvents.ts`) and the
  session's record among them (`stdoutRecord.ts`, "The record"), the one output
  they all go through (`hostOutput.ts`, "A reader that goes away"), what has
  been said of the session for a new reader (`sessionLines.ts`) and the follow
  socket a runner that takes the session over reads them on again
  (`followServer.ts`, "Following the session again"), Consola's MCP server at
  `/mcp` (the core's `adapters/mcpHttp.ts`) and an agent run's follow-ups
  (`followUpHttp.ts`).
- `session/main.ts` is the session host's entry: the package's `consola-host`
  bin and the entry its bundle is built from ("The bundle and the session
  template"). It listens for SIGTERM and SIGINT, then imports `bin.ts` beside it
  and calls its `main` ("Signals", below). It imports no package and nothing
  else (its `LAYERS` row reaches `session/bin` alone), so its listeners are
  there before anything loads.
- `session/bin.ts` is the session host's wiring, where the core and the session
  program meet: it parses the command line, builds the adapters and hands them
  the runtime (`consola-host session`, below). It reaches the core's three rings
  and the session's three; only the entry and `testing` reach it, and no ring
  of the core or of the session reaches the entry or the wiring.

The session program is the session host's code and nothing else of the
package's: its bundle holds the core and `session/`, never `machine/`,
`testing/` or a test (`scripts/bundle.ts` fails on one, and
`session/bundle.test.ts` reads esbuild's metafile for it).

**The machine host** is `src/machine/`, with the same three rings over the
core's, and its own bin and wiring ("The machine host", below):

- `machine/core/` (pure, held to what `core` is held to): a harness record and
  the instance it becomes (`harnessRecord.ts`), desktop main's requests
  (`requests.ts`), the access mode a new thread opens in (`openingMode.ts`),
  and which saved app document a session may hand main (`appDocuments.ts`).
- `machine/runtime/`: its sessions on one composition (`machineSessions.ts`),
  and whether an id is a saved app document of a session's thread
  (`appDocuments.ts`, over the orchestration's attachment ids).
- `machine/adapters/`: its server on a Unix socket (`machineServer.ts`, over
  the core's `listenHost`), Consola's MCP server on a loopback port of its own
  (`mcpListener.ts`), and its state folder, made private and locked
  (`stateFolder.ts`).
- `machine/main.ts`, its bin (`consola-machine-host`), which reaches
  `machine/bin.ts` alone, as `session/main.ts` reaches `session/bin.ts`; and
  `machine/bin.ts`, where the core and the machine program meet: its
  arguments, the ready line and the process.

No ring of either program reaches the other's, and no core ring reaches either.
- `src/testing/` is what tests share: `machine.ts` (a machine of a test's own,
  with fake CLIs), `setup.ts` (Vitest's setup file, which isolates the whole
  test process; "Tests" below), `replay.ts` (sessions whose Claude driver
  replays one of t3's recorded fixtures, its text generation naming every
  thread `REPLAY_TITLE` and every worktree branch `REPLAY_BRANCH`,
  `replay-branch`, as a harness formats a name; `loadCodexReplay` and
  `replayCodexDriver` do the same for Codex, on
  `@consola/harness-codex/testing`'s replay adapter), `hostClient.ts` (a raw RPC client
  of the host's wire, `WsRpcGroup`, with none of `@consola/conversation-client`'s
  checks, connected as t3's client connected: a ticket for the pass, then the
  socket; the host's own tests and `@consola/conversation-ui`'s use it, and a
  raw client of `attachments.upload` on a socket of its own,
  `connectAttachmentUploads`; the end-to-end test connects with
  `@consola/conversation-client` instead), `replaySession.ts`
  (the session command over a replay, which `session/bin.test.ts` starts with
  node), `replayMachine.ts` (the machine host's command over a replay, which
  `machine/adapters/machineServer.test.ts` starts with node, and which takes
  `--worktrees-dir` as the machine host does; with
  `CONSOLA_TEST_OUTBOUND_FILE=<file>` it appends every frame the replay's
  adapter sends the SDK to that file, a JSON line each; with
  `CONSOLA_TEST_REPLAY_PACE_MS` each recorded frame waits before it is
  emitted, as `replaySession.ts`'s does: `pacedTranscript`; and with
  `CONSOLA_TEST_MCP_APP=<file>`, or for the MCP app fixture, every instance's
  CLI answers its MCP connection for the stand-in server, as
  `replaySession.ts` does: the machine host's app document route's test and
  the desktop's `mcp-app.spec.ts` use it; and with
  `CONSOLA_TEST_TOOL_CALLS=<file>` its Claude makes the tool calls that file
  holds before it answers, `toolCallReplay.ts`, as the desktop's
  `open-in-changes.spec.ts` asks; the fixture `subagent`, paced, is a turn
  whose two Claude subagents are seen working, then done),
  `cellPass.ts` (a pass signed as the cell's `passSigner` signs one) and
  `conversationRecord.ts` (a session's stored events kept as an ended session's
  record in JSON, read back and folded as a client folds the live stream, with
  `@consola/conversation/orchestrationV2Projection`'s `applyThreadStreamItem`;
  `rpcServer.test.ts` and `threadRuntime.test.ts` compare it with what a client
  watching the session folded; and the record a host printed on stdout, read
  line by line as a runner reads it, `printedRecord`, then sealed as a runner
  seals it, carried as JSON and folded, `sealedPrintedRecord`, which
  `session/adapters/stdoutRecord.test.ts` and `session/bin.test.ts` read). No other
  ring reaches it, so only `*.test.ts` files, `vite.config.ts` and a
  test's `node` use it; it may use the test runner, t3's test kits and test
  seams, and reach `session/bin.ts` and `machine/bin.ts` (and the machine's
  sessions' test seam) to run their commands. `mcpAppReplay.ts` (42.42,
  CON-210) replays an MCP app: t3's `claude_mcp_tool_presentation` fixture
  (Claude calling a claude.ai connector's tools), its CLI saying it can draw
  apps and its MCP connection answered by a stand-in server of the test's
  (`ReplayMcpApp`: tools, `ui://` documents, answers), over
  `@consola/harness-claude/testing`'s `ClaudeReplayMcp`, with the CLI's
  session held open after the turn (`holdOpen`), as a live CLI waits, so the
  app's calls find it running. `replaySession.ts` reads the server from the
  file `CONSOLA_TEST_MCP_APP` names (or, for that fixture with no file, takes
  `replayScrapeApp()`, the stand-in whose scrape declares a policy, as a local
  sandbox's host is handed none of the test's variables:
  `@consola/cloud-session-e2e`'s MCP app case), and takes the session's state folder from
  `CONSOLA_TEST_STATE_DIR` (where the orchestration saves the app's document,
  `userdata/attachments/<id>.html`); `rpcServer.test.ts` and
  `@consola/conversation-ui`'s browser tests (`src/testing/hostSession.ts`)
  use both. `replayConsolaApps` makes the fixture's two recorded calls (its scrape, then its map)
  Consola's own app tools on `t3-code` (42.47, CON-215), answered by Consola's own code
  (`showChangesAnswer`, `writeArtifactAnswer`) and served by a stand-in with Consola's real
  listings and documents, so Claude's adapter captures a `t3-code` tool's app; `replayMachine.ts`
  reads the calls from the file `CONSOLA_TEST_CONSOLA_APP` names (`{ "calls": [...] }`), which the
  desktop's `consola-apps.spec.ts` and the machine host's test hand it, and with
  `CONSOLA_TEST_CONSOLA_APP_LIVE=1` serves them from the host's real server
  (`forwardToConsolaServer`; "Consola's MCP server and its apps"). `rpcServer.test.ts` also sends an MCP app's message (`context.app`)
  over the socket, as `@consola/conversation-client`'s `sendAppMessage` does,
  against a `simple` replay whose recorded prompt is replaced by the exact
  text Claude must be offered (the line naming the app, then the app's words
  fenced and quoted): the replay fails the turn on any other offer.

  `@consola/conversation-ui`'s browser tests use it too, by path, so a change
  here can break them: their global setup
  (`packages/conversation-ui/src/testing/hostSession.ts`) imports `machine.ts`
  (`writeFakeClis`, `readCalls`, `cliVariablesIn`, `homeVariables`, `pathWith`)
  and `mcpAppReplay.ts`, and spawns `replaySession.ts` with node, passing
  `simple full-access session --dev --session-id … --harness claude --port 0`;
  its `sendFixtureMessage.ts` imports `hostClient.ts` (`connectHost`: a ticket
  for the pass, then the socket) and `replay.ts` (`loadReplay`, `sendMessage`).
  Run `pnpm --filter @consola/conversation-ui test` after changing any of these.

  `@consola/cloud-session-e2e`'s test (`packages/cloud-session-e2e`, a cloud
  session end to end against the built cloud app) uses it too, by path: its
  `vite.config.ts` takes `setup.ts` as its setup file, and its
  `src/cloudSession.test.ts` imports `machine.ts` (`writeFakeClis`, `readCalls`,
  `cliVariablesIn`, `homeVariables`, `pathWith`) and `replay.ts` (`loadReplay`,
  `REPLAY_TITLE`); it talks to the host through `@consola/conversation-client`,
  not `hostClient.ts`. It has the runner's local sandboxes
  (`@consola/runner`'s `src/testing/localRunner.ts`) run `replaySession.ts`
  with node (`simple full-access session --pass-public-key … --session-id …
  --harness claude --port 0 --idle-minutes … --follow-socket …`, its
  `CONSOLA_TEST_SESSION_HOST`; `multi_turn` for its takeover's cases), and
  their follow script run the session command's `src/session/main.ts` with node
  (`follow --socket …`, its `CONSOLA_TEST_FOLLOW_HOST`), so a second runner
  takes the session over.
  Run `pnpm exec turbo run test --filter=@consola/cloud-session-e2e` after
  changing any of these, or the session command.

  `@consola/conversation-client`'s tests (`packages/conversation-client`) use
  it too, by path: its `vite.config.ts` takes `setup.ts` as its setup file,
  its `src/testing/replayHost.ts` imports `machine.ts` (`writeFakeClis`,
  `readCalls`, `cliVariablesIn`, `homeVariables`, `pathWith`) and spawns
  `replaySession.ts` with node (`simple full-access session --dev --session-id
  … --harness claude --port 0`, signing in with the `dev-pass` it prints, or
  `--pass-public-key …` in `--dev`'s place; with `CONSOLA_TEST_REPLAY_PACE_MS`
  for a turn that streams for a while; with `CONSOLA_TEST_RECORD_FILE=<file>`,
  which `replaySession.ts` reads, the session's thread is kept in that file as
  it closes, as an ended session's whole record made by
  `conversationRecord.ts`' `keptRecord`), its `src/conversation.test.ts` and
  `src/gateway.test.ts` import `replay.ts` (`loadReplay`), and its
  `gateway.test.ts` signs passes with `cellPass.ts` (`signCellPass`). Its
  typecheck reads these modules too. Run
  `pnpm --filter @consola/conversation-client test` after changing any of
  these, or the session command.

To add a ring, add a row to `LAYERS` and a case to the table in
`boundary.test.ts`. Test files are exempt from the layer rules.

No file imports another `@consola/*` package, tests included, but eight, each by
its own name or an entry point it exports, never a path inside it
(`@consola/runner-protocol/dist/index.js` is refused): `@consola/runner-protocol`
(MIT), what a runner, its cell (the cloud app) and the session hosts it starts
say to each other, which does no I/O, so every ring may name it;
`@consola/conversation` (MIT), the thread's wire forked out of t3's `contracts`
and `shared` (its ids, items, commands and RPC methods, and entry points such
as `@consola/conversation/socketFrameParts`, read from its `package.json`
`exports`), which does no I/O either, so every ring may name it too;
`@consola/harness-core` (MIT), what every harness builds on, forked out of t3's
`provider-core` and the harness parts of `contracts` and `shared`
(`packages/harness-core/AGENTS.md`), whose contract side (the package,
`/client`, `/modelShortName`: the provider and instance shapes, settings, model
selection) every ring may name, and whose Node side
(`@consola/harness-core/server/…`: the driver and adapter contracts, the
provider host, `HostProcess`) the rings that run the runtime may (`runtime` and
`adapters`, the session's two, `testing`, `session/bin.ts`), never a `core` ring; the
harnesses the host registers, `@consola/harness-acp-registry`,
`@consola/harness-claude`, `@consola/harness-codex`, `@consola/harness-opencode`
and `@consola/harness-pi` (MIT; Claude and Codex forked out of t3's lifted
server, the others out of `provider-acp-registry`, `provider-opencode` and
`provider-pi`: `packages/harness-acp-registry/AGENTS.md`,
`packages/harness-claude/AGENTS.md`, `packages/harness-codex/AGENTS.md`,
`packages/harness-opencode/AGENTS.md`, `packages/harness-pi/AGENTS.md`), Node
code which the same rings may name, never a `core` ring, each entry point by its own
name (`@consola/harness-codex/server`; none has a root), an entry named
`testing` staying a test kit (below, `HARNESSES` in `boundary.test.ts`;
`TEST_KITS` knows a harness's kit only by that name, so a fork that exports a
kit under another name extends `TEST_KITS` in the same change, or the rings
take it for Node code; Grok's, Kiro's and FX's harnesses, which the host does
not register, are refused); and
`@consola/orchestration` (MIT), t3's orchestration, what was left of its lifted
server once the harnesses had left it (`packages/orchestration/AGENTS.md`), Node
code the same rings may name, never a `core` ring, every module by its path
(`@consola/orchestration/orchestration-v2/Orchestrator.ts`, `ORCHESTRATION` in
`boundary.test.ts`, never the bare name), its `testkit/` modules, `….testkit.ts`
files and `testing` entry staying test kits (what the host serves
beyond the thread, t3's server wire, is its `serverWire.ts`; an embedded
orchestration's config is its `config.ts` `layerEmbedded`); and
`@consola/harness-testing`
(MIT), what harness tests run against, forked out of t3's `provider-testing`
(`packages/harness-testing/AGENTS.md`: replays, fake CLIs, a provider host for
tests), a test kit, which only `testing` and the tests may name, each entry
point by its own name (`@consola/harness-testing/replayWorkspace`; it has no
root), and which the host lists in `devDependencies` alone. A test file takes
the list of the module it sits beside (`adapters/x.test.ts` `adapters`'s,
`session/adapters/x.test.ts` `session/adapters`'s, `session/bin.test.ts`
`session/bin`'s), or of the one it tests (`session/bundle.test.ts` `session/bin`'s,
`machine/machineBundle.test.ts` and `machine/machineStage.test.ts` `machine/bin`'s,
`TESTED_MODULE`), and the test kits. Each is its layer's `consola` list in
`LAYERS`, with a case in the table for every ring. No file names the runner
(`@consola/runner`) or the sandboxes (`@consola/sandbox`): starting sandboxes
is the runner's. `scripts/`, outside `src/` and the rings, holds the build
scripts ("The bundle and the session template", "The machine host"); `scripts/build-template.ts`
imports `@consola/sandbox/e2b` to build the session template, so
`@consola/sandbox` is a devDependency of the host. No ring imports a script; a
test may (`machine/machineStage.test.ts` runs `scripts/stage-machine.ts`'s
functions), the one path out of `src/` the boundary test lets a file take.

No file imports t3's own packages (`@t3tools/*`, or t3's server as `t3`),
tests included, and `package.json`'s `dependencies` and `devDependencies` name
none of them (`T3_PACKAGES` in `boundary.test.ts`, and its `the package` case):
what the host runs is Consola's packages, forked out of t3, and the copy of t3
they were forked out of went in 42.56 (CON-224). Its tests used t3's client,
`@t3tools/client-runtime`, a devDependency, until 42.55 (CON-223) removed it:
`testing/hostClient.ts` is a raw client of the host's wire, and
`rpcServer.test.ts` calls the ticket route through t3's `EnvironmentHttpApi`
contract, which the orchestration's `serverWire.ts` exports.

## The shared core

What both programs run, and all they share:

- the thread runtime and its composition (`runtime/threadRuntime.ts`,
  `runtime/orchestration.ts`): one t3 thread per session, over
  `@consola/orchestration` ("The thread runtime");
- the harness registry (`runtime/drivers.ts`): the five harnesses the host
  offers (Claude, Codex, OpenCode, Pi and the ACP registry), each from its
  harness package and wrapped by `withoutCliCredentialsDriver`, never Cursor;
- the CLI-credentials guard (`runtime/credentials.ts`), which keeps Consola's
  harness code off a CLI's login ("The host never reads a CLI's login");
- the stand-ins (`runtime/standIns.ts`, "Stand-ins");
- the RPC server and t3's HTTP calls before the socket (`adapters/`, "The
  WebSocket server"), behind a program's access;
- the command policy and the session spec (`core/`).

It imports `@consola/orchestration`, the harness packages, `harness-core`,
`conversation` and `runner-protocol`, and no package of t3's. It knows neither
program; a program builds on it at three seams:

- **What it adds to a session.** `ThreadRuntime.openWith(spec, addition)`
  (`SessionAddition`): the runtime mode the session's thread opens in, the MCP
  sessions its provider sessions get, and what it opens once the thread exists
  (handed `OpenedThread`: the session's thread, project and model, and the
  orchestrator and provider registry it may act through), whose threads are the
  session's children (`ThreadHandle.children`): clients may read them,
  read-only (`readableThread`). `open(spec)` adds nothing. The session host's
  agent run is one (`session/runtime/agentRunSession.ts`, "Agent runs").
- **Who may connect, and to what.** `listenHost({ address, access, httpSession,
  incomingFrameMaxBytes? })`, where `address` is a port on a host or a Unix
  socket's path (`HostAddress`; a socket is made `0600` in a `0700` folder,
  `adapters/socketPath.ts`, "The machine host") and `access` is a `HostAccess`:
  t3's auth descriptor; a bearer credential's verifier (`Admission`, its
  expiry, or `CredentialRefused`) and the socket's tickets, for t3's calls
  before the socket; whether a socket may open, until when (its credential's
  end, `until`, and its session's, `sessionEnd`: either closes it with `4401`),
  and which session it is served (`SocketAdmission`: a `ServedSession`, its id,
  its environment, `hostEnvironment`, naming the machine or not, and its
  thread); the URL
  parameters a credential may travel in, which the server redacts; and the
  program's own routes, answered before anything else. `httpSession` is the
  session t3's calls before the socket serve, or `null` for a host that serves
  none (each a `404`). The session host serves its one session both ways, behind
  a pass, then a one-time ticket (`session/adapters/sessionServer.ts`, "The
  WebSocket server"); the machine host serves each socket the open session it
  names, to the owner of its Unix socket, with no credential.
- **One composition or many.** `buildComposition(layer, failed)` builds and
  starts a composition (`runtime/orchestration.ts`: `layerOrchestration`, one
  session's, or `layerComposition(options)`: its instances and its record, below)
  in the caller's scope, and `openSessionIn(composition, spec, addition, policy)`
  opens a session on it in the caller's scope (`OpenPolicy`: the runtime mode a
  new thread opens in, the commands a client may send it, whether it points the
  composition's text model at the session's instance, "Titles" below, and what
  its handle's `stop` ends). `ThreadRuntime.open` does
  both per session; the machine host builds one composition and opens many
  sessions on it.

What the core runs is Consola's packages, forked out of t3 (`conversation`,
`harness-core`, the harnesses, `orchestration`), and the host's own code over
them. `src/adapters/rpcServer.ts` serves t3's RPC as t3's `ws.ts` did, which was
never lifted: the small helpers `ws.ts` kept to itself are plain host code,
written as `ws.ts` has them (providers without their workspace snapshots, less
its machine-catalog branches; provider changes as deltas; the protocol check and
its `426` answer; the client's settings capabilities; t3's RPC server options
and provider-status debounce; the frame-parts wrapping of the socket). They
were last diffed against `ws.ts` at the last copy of t3 (t3's `c1bc3845`). A
helper that lives in a module of its own is imported from the orchestration
(`socketHeartbeat.ts`, `rpcInitialItems.ts`).

## The thread runtime

`src/runtime/` runs one t3 thread per Consola session, the thread id being the
session id. It composes the orchestration (`@consola/orchestration`, t3's
production orchestration) and writes no command handling, ingestion or
projection of its own.

- `orchestration.ts`: `layerOrchestration`, t3's `runtimeLayer.ts` `layer` (the
  orchestration core: orchestrator, ingestion, run execution, provider
  sessions, effect worker, title generation) plus its
  `layerEventInfrastructure` and t3's provider-continuation worker, over the
  infrastructure t3's `server.ts` builds for it, less the HTTP server: an
  embedded orchestration's `ServerConfig` (the orchestration's `config.ts`
  `layerEmbedded`: t3's paths under the state folder, `<stateDir>/userdata/…`,
  no HTTP server, browser or telemetry), in-memory `node:sqlite`, t3's settings
  service (shipped defaults, `<stateDir>/userdata/settings.json`), the
  source-control registry, which offers no forge (t3's forge clients stayed
  with t3 in 42.54, CON-222, so no pull request view or action is served), t3's layout command approvals
  for its task folders, t3's `ProviderHostLive` over that same
  config and settings, the model manifest, git and source control, and t3's
  `ProviderInstanceRegistry` hydrated from one driver, the session's harness's
  (`hostDriverFor`), by the orchestration's hydration, with t3's
  `ProviderRegistry` (its provider list) over it.
  Codex's installation service (`@consola/harness-codex`'s
  `CodexInstallation`) is composed only for a Codex session
  (`layerNoCodexInstallation`, "Stand-ins"), and built there on its first
  use (`layerLazy`).
  `startOrchestration` runs t3's startup order (`serverRuntimeStartup.ts`):
  settings, recovery, delegated tasks, then the effect worker; closing the
  scope shuts the providers down. `layerComposition(options)` is the same
  composition with two choices (`CompositionOptions`): its instances, one
  harness's default instance (`layerOrchestration`'s) or every instance the
  settings name of a harness the host registers, none by default, followed by
  t3's settings watcher (`fromSettings`, the machine host's); and its record,
  in memory or t3's SQLite file in the state folder (`record: 'file'`).
- `threadRuntime.ts`: `ThreadRuntime.open(spec)` builds that for the session's
  harness in the caller's scope (`buildComposition`) and opens the session on it
  (`openSessionIn`): points t3's text model at the session's provider (below),
  files the session's folder as its project (t3 takes a turn's cwd from its
  project, and keeps one project per folder, so a session in a folder the
  record already has a project for joins it) and dispatches `thread.create`,
  unless the record already holds the thread, which is then followed as it is.
  `ThreadRuntime.openWith(spec, addition)` does the same with what a program
  adds to the session (`SessionAddition`, "The shared core"): its runtime mode
  for `thread.create`, its MCP layer in place of the stand-in, and what it opens
  once the thread is followed, whose threads become the handle's `children`;
  it answers the handle and what was added (`OpenedSession`).
- `drivers.ts`: `HOST_DRIVERS`, t3's drivers for the five harnesses (never
  Cursor; Antigravity's harness is not registered), each wrapped by
  `withoutCliCredentialsDriver`; `hostDriverFor`, the one of them a harness
  runs; each harness's default model; `titleModelSelection`, the text model a
  session host's open writes ("Titles" below); and what the orchestration,
  which names no harness, asks of the harnesses the host registers
  (`packages/orchestration/AGENTS.md`, "It names no harness"): their settings
  forms (`HOST_SETTINGS_FORMS`, one per driver, for `ProviderSettingsCatalog`),
  what they know of their own failures (`HOST_TURN_FAILURES`, for
  `ProviderTurnFailures`: Claude's refusals before a prompt, Codex's unanswered
  requests and failure codes, an ACP agent's failed session reload, each a
  predicate its harness exports) and their manifest rules
  (`HOST_MANIFEST_CHECKS`: Claude's adapter metadata). `orchestration.ts`
  provides the three (`layerHarnessKnowledge`), with where a thread's title
  goes (the orchestration's `ThreadTitleModel`, `ON_THREAD_INSTANCE`: "Titles"
  below). The unguarded list is not
  exported, and `layerOrchestration` takes no drivers: it hydrates
  `hostDriverFor(harness)` alone, through the orchestration's
  `ProviderInstanceRegistryHydration.layer`, handing it the drivers' harness
  infrastructure (Claude's query runner, Codex's app-server client factory, the
  ACP registry's catalog).
- `credentials.ts`: the guard that keeps every driver off a CLI's login (below).
- `standIns.ts`: services that are not t3's own (below, with the rest).

### The handle

```ts
type ThreadHandle = {
  snapshot(): OrchestrationV2ThreadProjection; // t3's getThreadSnapshot, kept current
  snapshotSequence(): number; // the last stored event snapshot() holds
  snapshots(): Stream<OrchestrationV2ThreadProjection>; // snapshot() now, then each newer one
  events(afterSequence?: number): Stream<OrchestrationV2StoredEvent, ThreadRuntimeError>;
  dispatch(
    command: OrchestrationV2Command,
  ): Effect<{ sequence: number }, NotOfferedError | ThreadRuntimeError>;
  mcpApps: McpAppRequests; // the orchestration's: an MCP app's tool calls, reads and context
  turnItem(itemId: TurnItemId): Effect<OrchestrationV2TurnItem | null, ThreadRuntimeError>; // read whole
  appDocument(attachmentId: string): Effect<Uint8Array | null>; // an MCP app's saved document
  server: ThreadServerView; // what the server-config RPC reads
  lastActivityMs(): number;
  ended: Effect<never, ThreadStreamEnded>; // fails once snapshot() would stop following the thread
  closed: Effect<void>; // completes once the session's scope closes; dispatch is refused from then on
  stop: Effect<number, ThreadRuntimeError>; // closes it early, ends its run, answers its last sequence
  children: ChildThreads | null; // threads a program's addition started (an agent run's agents)
  sideChats: SideChats | null; // the session's side chats (CON-262), null for an agent run's session
  subagents: SubagentThreads | null; // its subagents' threads, read-only, null for an agent run's session
  worktrees: SessionWorktrees | null; // its own worktree's setup, where its program makes worktrees
};

type ThreadServerView = {
  providers: ProviderRegistry; // t3's, over the hydrated ProviderInstanceRegistry
  settings: Effect<ServerSettings, ServerSettingsError>; // t3's settings service
  settingsChanges: Effect<Stream<ServerSettings>, never, Scope>;
  cwd: string; // the session's folder
  keybindingsConfigPath: string; // t3's config paths
  logsDir: string;
};
```

- `snapshot()` is refreshed on every stored event by t3's unbounded
  `streamStoredEvents`, so a pending approval is there with no client
  connected. Project it for the wire before sending, as t3's `ws.ts` does.
  `snapshots()` is the same projection as a stream: the current one, then
  each that replaces it, after the refresh, so a reader never sees an event
  before `snapshot()` holds it.
- `events(after)` is t3's `streamStoredEventsFrom({ threadId, afterSequence })`:
  stored events replayed, then live, projected for the wire. To join a
  snapshot, read `snapshotSequence()` and `snapshot()` together and pass that
  sequence: no event is missed or repeated (Review Focus 2).
- `dispatch` asks `decideCommand` first, with its program's list
  (`OpenPolicy.commands`), and refuses anything not offered with
  `NotOfferedError`, before t3 sees it. What both programs offer
  (`OFFERED_COMMANDS`, the session host's whole list) is a message, a stop, an
  answer, the thread's model, and the queue behind a turn: `queue.resume` and
  `queued-run.start` (letting the queue a stop held go, or one run of it) and
  `queued-run.cancel` (removing a queued message), which
  `threadRuntime.test.ts` runs on a queue the `turn_interrupt` replay's stop
  held, and `queued-message.promote-to-steer` (sending one into the turn under
  way, its `message_steering` replay). Editing a queued message is not. The machine
  host adds the person's change of the thread's access mode
  (`MACHINE_HOST_COMMANDS`: `thread.runtime-mode.set`, "The host never moves a
  thread's access mode" below), which is refused with
  `RuntimeModeChangeRefused`, in words, while a turn runs on a provider session
  that cannot change its mode in place (`decideRuntimeModeChange`, read from a
  fresh snapshot): t3's orchestrator ends such a session for the change, which
  would end the turn with it. A command
  that takes an id the host keeps for its own (`claimsHostId`, "Agent runs") is
  refused with `HostIdRefused`; a `queued-run.cancel`, `queued-run.start` or
  `queued-message.promote-to-steer` whose run carries a message that is not a person's (`decideQueuedRun`: the
  host's own, a subagent's report, a provider's notification; read from a
  fresh snapshot) with `QueuedRunRefused`; a
  `queued-message.promote-to-steer` whose `targetRunId` is not the thread's
  active run with `NotTheTurnUnderWay`, and one into a turn that waits on the
  person's answer (`waitsOnPerson`: a pending `live` request) with
  `TurnWaitsOnPerson`, where a `message.dispatch` that would join it queues
  instead; one whose `modelSelection` (a
  message's, or `thread.model-selection.set`'s) or `providerInstanceId` names a
  provider instance other than the thread's own, the one it opened on
  (`otherInstanceNamed`), with
  `InstanceRefused`, since t3 takes another instance's model as a provider
  switch (on the machine host, off `nofolder-<id>` onto `harness-<id>`, which
  loads the folder: "Folder trust"), while another model of its own instance
  is the person's to pick; and every command once the session
  is closed with `SessionClosed`. It answers t3's dispatch result, the
  sequence the command's events were stored at; a command id t3 already
  accepted is not run again (t3 answers its first sequence).
- `closed` completes once the scope the session was opened in closes, before
  anything the session opened stops (its finalizer runs first), or once `stop`
  runs: from then on `dispatch` refuses every command, and a dispatch already
  under way is waited for (up to 5 seconds). The machine host closes a
  session's sockets on it ("The machine host").
- `stop` stops the session ahead of its scope's close and answers the last
  sequence its thread stored once stopped, read from the record
  (`snapshotSequence()` follows it a moment late): it closes the session
  (`closed`), then, where the composition is the session's alone
  (`OpenPolicy.stop` `composition`, the session host's), shuts the
  orchestration down as the composition's close would (`orchestration.ts`'
  `shutdownOrchestration`: its provider sessions released `server_shutdown`,
  then reconciled), so what t3 stores as it ends a run (the run cancelled, a
  request left open) is stored while the thread is still followed; the close
  runs it again and finds nothing left. The machine host's sessions take
  `commands` (closing alone), since it lets a session's provider sessions go
  itself. Uninterruptible, and run once. The session host's record prints
  through its answer ("The record").
- `mcpApps` is the orchestration's `McpAppRequests` (`mcpApps/McpAppRequests.ts`):
  what an MCP app drawn in the thread asks of its server. It finds the app by
  the row that drew it, reaches only that app's server, through the provider
  session that ran its tool, refuses a tool hidden from the app
  (`_meta.ui.visibility`), and keeps the app's context for the model as the
  app's: a provider gets it after a line naming the app, quoted
  (`McpAppModelContext.forProvider`, `@consola/conversation/mcpApp`'s
  `mcpAppModelContextText`), so the app can neither close the tag it rides in
  nor pose as Consola or the person.
- `turnItem(itemId)` is one of the thread's items as a client reads it on
  demand (the orchestrator's `getTurnItem`, projected for detail as t3's
  `ws.ts` does, `projectTurnItemForDetail`): what the thread's projection
  leaves out, such as the result an MCP app's tool returned, which its frame
  hands the app.
- `commandOutput(itemId)` is one of the thread's commands' output (the
  orchestration's `CommandOutputHub`): the bounded tail, what the command
  prints as it runs, then its final output, which ends the stream.
- `turnItemImage(itemId, image, offset)` is one image of one of the thread's
  items ("An item's images", below).
- `appDocument(attachmentId)` is an MCP app's document as the orchestration
  saved it (`McpAppSnapshot`, under its state folder's `userdata/attachments`,
  found as its attachment store finds one, `resolveAttachmentPathById`): its
  bytes, or null when none is saved under that id. The session's record
  carries it ("The record", below).
- `ended` fails with `ThreadStreamEnded` once the stream that keeps
  `snapshot()` current (t3's `streamStoredEvents`, which runs as long as the
  orchestration does) ends or fails: from then on the snapshot, and the status
  and title the host prints from it, would go stale. The session command then
  stops with exit 1 (below). Its interruption as the scope closes is the
  session's own stop, and logs nothing. `layerForTests`'s `endEventsAfter`
  ends it early, for the tests.
- `server` hands out the services of the composition t3's `ws.ts` builds its
  server config and provider list from, so nothing served is made up: t3's
  `ProviderRegistry` (one snapshot per provider instance, and its changes), its
  settings and their changes, the session's folder and t3's config paths.
- `children` are the threads a program's addition started (`SessionAddition`,
  "The shared core"): an agent run's dispatched agents. A client may read one,
  read-only (`readableThread`: its snapshot and events); no command reaches one
  from a client. `null` for a session `open` opened, with nothing added.
- `sideChats` (CON-262) are the side chats `/side` and `/btw` start: threads
  t3 forked from the session's thread as side chats (`thread.fork` with
  `sideChat: true`, at its last settled point), which inherit its project,
  folder, instance (on the machine host `harness-<id>` or `nofolder-<id>`, so
  the person's folder answer holds) and access mode. A thread is one when the
  record says so as it is asked (`lineage.sideChat`, its parent the session's
  thread, not deleted: `getThreadShell`), never because a client named it, so
  a host restarted over its record serves them again and nothing else
  (another session's thread or side chat, an agent's) reads as one. A client
  reads one as it reads the session's thread (`readable`: its snapshot read
  then, and its events after it), reads its items whole (`turnItem`), runs its
  MCP apps' requests, uploads for it, and sends it the program's commands,
  each check that reads a thread reading the side chat's own (`dispatch`).
  `list` and `changes` are them in the order they were started (from the
  thread's context transfers, as the orchestrator's `liveSideChatIds` reads
  them), listed again after a thread is created or one of them is deleted or
  renamed (`sideChats.subscribe`, below). With side chats, `dispatch` also
  offers `SIDE_CHAT_COMMANDS`: `thread.fork` only as a side chat of the
  session's own thread from `latest_stable` into an id not under the host's
  prefix (`decideSideChatFork`), and `thread.delete` only `onlyIfUnused` and
  only of one of them, never the session's own thread
  (`decideSideChatDelete`), each other refused with `SideChatRefused` in
  words; a command naming any other thread is `ThreadNotServed`. `null` for a
  session a program added threads to (an agent run's, whose threads are the
  host's and whose children stay read-only). A session never opens on a thread
  forked from another (`openSessionIn` refuses one the record holds with a
  parent), so a side chat's id is never served as a session. The machine host
  lets a closed session's side chats' provider sessions go with its own; the
  session host's record holds the session's own thread alone, so an ended
  cloud session's record carries no side chat.
- `subagents` are the threads of the session's subagents: each subagent an
  agent starts (Claude's Agent tool, Codex's collaboration tools) has a thread
  of its own in the record, with no runs (its work is a root turn with none). A
  thread is one when the record says so as it is asked
  (`makeSubagentThreads`): its lineage is a subagent's
  (`relationshipToParent`), and its parents lead, through subagents alone, to
  the session's own thread or one of its side chats. A deleted thread on the
  way, a chain that comes back to itself and one over `MAX_SUBAGENT_DEPTH`
  lead nowhere, so neither another session's subagent, a fork nor an id a
  client made up reads as one. A client reads one as it reads a side chat
  (`readable`, `items`: `ReadableThreads`, which both are), and writes nothing
  to it: every command naming one is `ThreadNotServed`, and no upload or MCP
  app's request reaches one. A subagent's approvals are asked on the thread that
  holds the turn it was started in, where they can be answered, and so are
  Claude's questions (`subagentThreads.test.ts` answers a Codex subagent's
  approval). Two cases are not: Claude denies a background subagent that asks
  after that turn ended, and a Codex subagent's question is put on the
  subagent's own thread, which nothing can answer. Claude keeps a subagent's own subagents on the thread
  whose turn they run in, beside the one that started them, and Codex keeps
  each on the thread of the one that started it. `null` for a session a program
  added threads to (an agent run's).
- **A message that defers its start for a worktree** (`message.dispatch` with
  `dispatchMode.type` `defer_start`, `@consola/conversation/worktrees`) would
  leave its run `preparing` until something makes the worktree. So `dispatch`
  refuses one with `WorkspaceStartRefused`, in words, wherever the program
  hands in no worktree policy (`OpenPolicy.worktrees`: the session host, and a
  machine host started with no worktrees folder), and otherwise only where the
  policy's check lets it run (`decideWorkspaceStart`, "A conversation's own
  worktree", below), read from a fresh snapshot, one such message at a time.
  `worktrees` is that policy's setup for the session's own thread (its
  progress and the setup card's actions), null without one.

## The WebSocket server

`src/adapters/rpcServer.ts` serves one session's thread to t3's chat UI at
`ws://<host>:<port>/ws`, with Effect's RPC server over t3's own `WsRpcGroup`
(t3's server wire, which the orchestration's `serverWire.ts` gives the host from
what it holds of t3's `contracts`, and which merges the thread's methods,
`@consola/conversation`'s `WsThreadRpcGroup`, into the rest),
one RPC server per connection, as t3's `ws.ts` runs it. `listenHost(options)`
listens in the caller's scope and answers the port (`0` asks for an ephemeral
one) and `connectedClients()`, the connections open now (each counts from the
moment its program's access lets it in until its socket closes; a refused one
never counts). `host` is the caller's: the server adds no default bind
address. Who it lets in is its program's `HostAccess` ("The shared core"): the
core keeps no credential, and serves the program's own routes first. The
session host's server is `session/adapters/sessionServer.ts`
(`listenSessionHost`, with the options the core's took before: the session's
pass key, `dev`, the session and its agent run): a pass, then a ticket, as
below, and an agent run's `/mcp` and follow-ups as its routes ("Agent runs").
`ws.ts` itself is not lifted; the handlers are host glue that calls the
helpers `ws.ts` calls, and its small private helpers are plain host code ("The
shared core"). Every socket
carries t3's heartbeat (`withSocketHeartbeat`, lifted: a frame every 20
seconds), as t3's route wraps its sockets, so a proxy in front of a sandbox's
port does not close an idle chat.

- **The key at start.** `listenSessionHost` parses `publicKeyPem` once
  (`parsePassKey`), before it binds the port, and fails with `PassKeyInvalid`
  when it is not an Ed25519 public key in SPKI PEM form (the error names the
  problem, never the key). Every connection's pass is verified against that
  parsed key, so a misconfigured key stops the host instead of refusing
  everyone in silence.
- **The pass first, then a ticket.** `GET /ws` is the socket, and the two
  calls a client makes before it, the descriptor and a ticket (as
  `@consola/conversation-client` makes them), are answered over HTTP
  (`hostHttp.ts`, below); any other method or path gets a `404` before anything
  is looked at, the routes t3's client also read once connected included, and
  a request whose target no URL can be made of (`GET // HTTP/1.1`) a `400`.
  The pass travels only in the `Authorization: Bearer` header of those calls,
  where it is verified (`verifyPassWith`) before anything else is answered:
  a compact JWS signed with EdDSA by the cell's key (jose, `algorithms:
  ['EdDSA']`, so `none`, HMAC and every other algorithm are refused), that
  `readPass` takes for a pass: its header's `typ` is `PASS_TYPE` and its
  payload the protocol's claims, read by `@consola/runner-protocol`'s
  `readPassClaims` (`aud` `PASS_AUDIENCE`, the fields it names and no other,
  a lifetime of `PASS_MAX_LIFETIME_SECONDS`, 300 s, or less). So a pass is
  exactly what the cell's `passSigner` signs (`passVerifier.test.ts` signs one
  with `passClaims` and that header), and another audience, no `typ`, or a
  longer life is `invalid`. Then `checkPassClaims` judges the time and the
  session: `exp <= now` is expired, 60 s of clock skew for `iat` only, `sid`
  first. A `--dev` host alone takes its own longer pass (`PassLifetime`
  `dev`, below).

  The socket opens with a **ticket** alone (`wsTicket`, where a client puts
  the one it was issued), never with a pass (`socketTickets.ts`). A ticket is
  32 random bytes the host issued for a pass it just verified, held in memory
  only, good for one socket once, for `TICKET_LIFETIME_MS` (30 s) or until its
  pass expires if that comes first; the host holds `MAX_TICKETS` (64) at most,
  dropping the oldest. No ticket, one it never issued, one used already or
  expired, and a pass in a ticket's place or in a `pass` parameter are all
  refused alike: the WebSocket is upgraded and closed with `4401` (`A valid
  socket ticket is required.`). So what a socket's URL carries, which a
  browser's developer tools and a proxy's logs show, opens nothing once used
  or a moment old. The pass and its claims are never logged, and
  `PassRejected` carries the reason only. No tracer sees either: the server
  makes no HTTP request span (`HttpMiddleware.TracerDisabledWhen`), which
  would record a request's URL, and the RPC server traces nothing
  (`disableTracing`). Every request also runs with `pass` and `wsTicket` among
  effect's redacted query parameters (effect's own
  `UrlParams.CurrentRedactedNames` plus those two: the session's access,
  `sessionHostAccess`, names them in its `redactedUrlParams`, which the core's
  `hostRedactedUrlParams` adds to effect's list), so whatever shows a URL the
  server handles redacts them (`rpcServer.test.ts` reads a served request's
  inspection with a real pass and ticket in its URL). Then, as t3, a client must speak
  orchestration protocol 2 (`426` otherwise).
- **The pass bounds the connection.** A socket a ticket let in is closed with
  `4401` (`The session pass has expired.`) at the `exp` of the pass the ticket
  was issued for, as a ticket for that pass would be refused then (the
  session access's `SocketAdmission` `until`, which the core's `serveRpc` keeps
  with a timer forked in the connection's scope, so a socket that closes first
  cancels it). A client that then asks for a ticket with the expired pass is
  refused (`401`) (`rpcServer.test.ts` "closes a connection it let in with
  4401 when its pass expires").
  `@consola/conversation-client` gets there first: it renews its pass before
  the `exp` and opens a socket with the new one in the old one's place
  (its `AGENTS.md`, "How it connects").
- **What is served** is `SERVED_METHODS`, the one list, with why each is
  there and who calls it: what `@consola/conversation-client` calls, and
  nothing else. t3's client also called `orchestration.subscribeShell`, which
  the host served until no client called it (42.55, CON-223, removed it) and
  refuses like any other method since (CON-222). It refused
  `server.refreshProviders` from CON-222 too, until the composer's menus came
  back (CON-262, below), and `orchestration.subscribeCommandOutput`, until the
  work log drew a command's output as it runs. The list:
  `orchestration.subscribeThread` and `orchestration.dispatchCommand` (the
  thread), `subscribeServerConfig`
  (a client's session, `@consola/conversation-client`'s `rpc/session.ts` as
  t3's before it, is ready only once its first snapshot arrives; it carries
  the provider list), `server.probe` (the session's liveness check,
  which answers the server's time, as t3's does), the four
  `mcpApps.*` methods (an MCP app's tool calls, its tool's definition, its
  resource reads and its context for the model: `ThreadHandle.mcpApps`, for an
  app drawn in the session's own thread; another thread, or a context for
  another conversation, is `McpAppRequestError` `not-an-app` before the
  orchestration is asked), and `orchestration.getTurnItem` (one of the
  session's thread's items read whole, `ThreadHandle.turnItem`: what the
  projection leaves out, for a row the person opens, and for an app's frame,
  which hands the app the result its tool returned; another thread is t3's
  typed not-found error), `orchestration.subscribeCommandOutput` (one
  command's output while its row is open, `ThreadHandle.commandOutput`: live
  as it runs, then its final output; another thread is t3's
  `OrchestrationV2CommandOutputError`), and the two the composer's
  menus read (CON-262): `server.refreshProviders` (the slash commands and
  skills of the session's folder, which the `/` and `$` menus list:
  `refreshSessionProviders`, one scan of the session's own folder on the
  thread's own instance, `ThreadServerView.instanceId`, which is what an
  instance or folder left out means; another instance or folder is
  `ProviderSetupError`, and so is every t3 flag that acts past one folder,
  `REFUSED_REFRESH_FLAGS`: a model rediscovery, the model manifest, usage
  limits, secret references, which the host keeps none of, the machine
  catalogs and a reply with no providers. The handler is handed the registry's
  one-folder scan alone, so no refresh can fall back to one of every instance
  a composition holds, and it answers the session's instance alone; a folder's
  probe loads the instance's setting sources, which can
  run what the folder's settings name, such as Claude's `apiKeyHelper`, so
  another instance's probe of it, on the machine host `harness-<id>` beside a
  no's `nofolder-<id>`, would load what the no kept out, and the no's own
  instance lists no project command or skill) and `projects.searchEntries`
  (the files and folders of the session's own folder, which the `@` menu
  lists, over t3's workspace index, `WorkspaceEntries`, which the composition
  composes, `ThreadServerView.searchEntries`; any other folder is t3's
  `ProjectSearchEntriesError`, saying `This host searches only its session’s
  folder.`), and Consola's own `sideChats.subscribe`
  (`@consola/conversation/sideChats`, CON-262: the session's side chats, then
  the list again as it changes, `ThreadHandle.sideChats`; none for a session
  that offers none), which a client finds them by, since t3's client read
  them from its shell, which the host no longer serves;
  `running.subscribeServers`, `running.stopServer` and `running.stopCommand`
  ("What the agent has running", below); and Consola's own
  `worktrees.subscribeSetup` and `worktrees.setupAction`
  (`@consola/conversation/worktrees`: the preparation of the worktree the
  session's first message asked for, as its stages go, and the setup card's
  actions, `ThreadHandle.worktrees`), for the session's own thread alone
  (another thread, a side chat or a subagent's thread included, is
  `EnvironmentAuthorizationError`), and refused as a method the host does not
  serve (`NotOfferedByHost`) where its program makes no worktrees.
  `projects.searchEntries` searches the folder the conversation works in now:
  its thread's worktree, else the session's folder (the client names the
  session's folder, as its config says). Nothing else of t3's
  `projects.*` is served: no content search,
  listing or write. Whether a tool that writes may run is the person's,
  asked by the frame (`@consola/conversation-ui`, "MCP apps"); the host checks
  what an app may reach. Consola's own, beside t3's group, are
  `attachments.upload` and `attachments.read` ("Attachments", below) and
  `turnItems.readImage` ("An item's images", below). Each of t3's follows its
  `ws.ts` handler; what the host leaves out is named at the handler
  (keybindings, themes, usage-limit sources, host pressure, bounded history
  windows, on-demand machine catalogs). Only the session's own thread is
  served (and, read-only, an agent run's dispatched agents' threads, "Agent
  runs", and the session's subagents', `ThreadHandle.subagents`, and, read and
  written, the session's side chats, `ThreadHandle.sideChats`): another thread
  id is t3's typed not-found error, and a command naming one is refused
  (`ThreadNotServed`). A
  command t3's orchestrator refuses is answered as `ws.ts` answers it: t3's
  `userFacingDispatchErrorMessage` of the refusal in `message` and `detail`,
  except where t3's words for the queue's commands name what Consola does not
  offer (t3's Continue, for a thread a usage limit stopped) or a run's id
  (`hostRefusalWords`, `core/commandPolicy.ts`).
- **Every other method** answers `NotOfferedByHost` (`{ method }`, message
  `This host does not offer <method>.`). Each method declares t3's own
  failures, and a client decodes only those, so the refusal
  travels as the request's defect: the client sees a defect named
  `NotOfferedByHost`, and the socket keeps serving (`disableFatalDefects`).
- **Snapshot then live.** `subscribeThread` reads `snapshotSequence()` and
  `snapshot()` together, sends the snapshot projected for the wire, then
  `events(snapshotSequence)` through t3's live coalescer: nothing missed or
  repeated (Review Focus 2). A cursor (`afterSequence`) is replayed as t3
  replays it (`decideThreadResume`), or answered with a snapshot. Each client
  is its own subscription, and a command runs once whoever sends it (Review
  Focus 4).
- **The environment is the session.** The config's environment id is the
  session id, it advertises no optional capability but `freshContext` (a
  message sent with `freshContext: true` starts a new provider session in the
  same thread, which the composer's `/clear` arms, CON-262; `message.dispatch`
  carries it to the orchestration as it is), `commandOutputStreaming` (it
  serves `orchestration.subscribeCommandOutput`) and, where the session offers
  them, `sideChats` (`/side` and `/btw`, `ThreadHandle.sideChats`),
  `subagentThreads` (its subagents' threads may be followed and their items
  read, `ThreadHandle.subagents`; an agent run's session offers neither) and
  `worktrees` (a worktree its first message may ask for,
  `ThreadHandle.worktrees`: the machine host's, started with a worktrees
  folder): what the host does not serve, a client does not offer. Its auth
  descriptor is its access's (the session
  host's says a bearer pass lets a client in).
- **Before the socket** (`src/adapters/hostHttp.ts`). A client connects to a
  backend on another origin as t3's web app connected to a desktop's secondary
  backend (t3's `connection/resolver.ts` → `authorizeBearer`): it reads the
  environment's descriptor, asks for a socket ticket with its bearer token and
  opens the socket with that ticket (a new ticket for every connection it
  opens), as `@consola/conversation-client` does (its
  `authorization/remote.ts`). The host answers each as t3's handler does, with
  t3's schemas, and the pass is the bearer token, the only credential the host
  takes:
  - `GET /.well-known/consola/environment`: the descriptor (the config's
    environment, above), unauthenticated as in t3, which serves it at
    `/.well-known/t3/environment`; the host answered that too, for t3's own
    client, until 42.55 (CON-223) removed it. It names the session id
    and `Consola host`. Since anyone who reaches the port reads it, a host
    bound past loopback (a sandbox's public port) names no platform or
    version: `os` `unknown`, `arch` `other`, `serverVersion` `unknown`
    (`GENERIC_SERVER_VERSION`; a client only shows it, and whether it can
    talk to a host is the orchestration protocol's to say). On loopback or
    with `--dev` it names its own platform and the host's version
    (`HOST_VERSION`, `package.json`'s; `sessionHostEnvironment`, over the
    core's `hostEnvironment`).
    The config a pass holder reads carries the same environment.
  - `POST /api/auth/websocket-ticket/rpc` with `Authorization: Bearer <pass>`:
    `{ ticket, expiresAt }`, a new ticket (above), `expiresAt` its own end.
    The pass never reaches the socket's URL.
  - A refused pass at the ticket is t3's `401` `EnvironmentAuthInvalidError`
    (`missing_credential`, or `invalid_credential` for every other refusal,
    another session's pass included: the ticket call declares no other
    answer). `@consola/conversation-client` then asks its app for a new
    pass, once, and a second refusal blocks it (its `AGENTS.md`, "How it
    connects").
  - Every answer, a `404` included, carries t3's browser API CORS headers
    (`HttpMiddleware.cors` with the orchestration's `httpCors.ts` lists: any origin,
    no cookies), so a page on another origin can make these calls and read a
    `404`.
  - **Every other route is a `404`**, whatever pass and headers it carries,
    the three t3's client also read once connected included, which the host
    served until no client read them (42.55, CON-223, removed t3's client)
    and answers no more since (CON-222): `GET /api/auth/session` (who the
    pass let in, and until when), `GET /api/orchestration/shell` (the thread
    list's shell) and `GET /api/orchestration/threads/:threadId/bounded` (a
    cold thread's bounded snapshot). So are the other routes t3's contract
    names (a thread's full snapshot, its transcript and history pages, the
    project list): no client of Consola's asks for them. The config still
    says `threadSnapshotPagination: true`, as t3's server sets it;
    `@consola/conversation-client` does not read it, and opens a thread over
    the socket alone.
  - A failure of the host's own while answering (not a refused pass, which is
    an answer) is logged to stderr, the request's pass taken out of it, and
    answered `500` (`hostHttp.test.ts`).
- **No client tracking in `ws`.** The HTTP server makes its `ws`
  WebSocketServer at the first upgrade and closes it with the scope, before
  its own finalizer closes the sockets; with `ws`'s client tracking that close
  waits for every socket to end, so a scope closed with a client connected
  would hang. `listenHost` turns it off (`websocket: { clientTracking: false }`).

Nothing under `adapters/` reaches the Cursor SDK, or any harness the host does
not register: the orchestration's modules `rpcServer.ts` imports
(`serverSettings.ts`, `orchestration-v2/ThreadManagementService.ts`,
`provider/ProviderSettingsCatalog.ts`, …) name no harness, which the
orchestration's `boundary.test.ts` checks along every chain ("No harness the
host does not register is in its graph", below), and the settings it redacts
for a client take their secret fields from the forms the host registers
(`HOST_SETTINGS_FORMS`, through `providerSecretFieldsOf`).

### Attachments

A message names its attachments by the ids the host stored them under, and
the bytes come first, in chunks over the same socket
(`@consola/conversation/attachmentUpload`, `attachments.upload`, CON-232),
never inside the message's frame. The server merges the upload's group into
t3's (`HostRpcGroup`), serves it for the session's own thread alone, and hands
each chunk to the session's store (`ThreadHandle.attachments`,
`runtime/attachmentUploads.ts`) whose decisions are `core/attachmentUpload.ts`'s.
The bytes are the person's and untrusted:

- **Where they go.** Into the orchestration's attachments folder
  (`ServerConfig.attachmentsDir`, under the host's state, never the session's
  folder), where every harness reads an attachment from
  (`resolveAttachmentPath`). An upload is written to
  `upload-<uploadId>.part`, opened once with `wx`, so nothing already there,
  a link included, is written through, in order and never past the size its
  description gave (a chunk the host has, or one past a gap, writes nothing
  and is answered with what the host holds). Once whole it is renamed into
  place under a new id of the thread's (`createAttachmentId`), its path made
  by the orchestration's own rules, so a name never becomes a path.
- **What is stored.** An image only when its first bytes are the type it was
  sent as (`sniffImageType`: PNG, JPEG, GIF or WebP; an SVG, HTML or a script
  under an image's name is refused, `not-an-image`, and its bytes deleted); a
  file's bytes as they came, which the agent is told the path of and reads as
  a file. A file's bytes are never checked, so a file that says it is an image
  (`image/…` in any case, an SVG's `image/svg+xml` say) is stored as
  `application/octet-stream` (`storedMimeType`): Pi's harness sends any
  `image/…` attachment to its model as an image.
- **A name** is never a path, and the agent reads it in its prompt
  (`[Attached file "<name>" is saved at: <path>]`), so the wire refuses one
  with a control character, a line or paragraph separator or an invisible
  formatting character (a right-to-left override would hide its extension),
  and harness-core quotes it, in a turn's prompt and in the title prompts
  with its type (`quoteAttachmentName`: quotes and backslashes escaped,
  anything invisible written as `\u{…}`), so it closes neither its quote nor
  its frame.
- **How much.** At most `MAX_RECEIVING_UPLOADS` (8) under way at once, and
  `UNSENT_UPLOADS_MAX_BYTES` (256 MiB, twice the 128 MiB one message may
  carry in all, `ATTACHMENT_MESSAGE_MAX_BYTES`) of uploads no message has
  named yet; past either a new upload is `busy`. So a whole message uploads
  while no more than one other message's worth is held unsent (a send that
  failed part-way); nothing deletes an unsent upload but its hour. An upload
  with no chunk for `UPLOAD_IDLE_MS` (10 minutes), or not whole within
  `UPLOAD_MAX_MS` (half an hour, however often its chunks come: a drip of a
  byte every few minutes would otherwise hold its place for good), and a
  stored one no message names within
  `UNSENT_KEEP_MS` (an hour), are dropped and their bytes deleted: by a timer
  every `SWEEP_EVERY_MS` (a minute), so a quiet session keeps nothing past its
  time, and before every chunk and every message, so a message never names
  one past its hour. Partial files a host killed outright left are the
  orchestration's start-up sweep's (`sweepStalePendingAttachments`: every
  `.part` an hour old).
- **What a message may name.** `ThreadHandle.dispatch` checks every
  attachment a `message.dispatch` names, and every one a
  `runtime-request.respond` carries (`attachmentsByQuestionId`), against what
  it stored for the thread, with the same type, name, type of content and
  size (`decideNamedAttachments`), and hands the orchestration its own copy of
  each, so nothing a client added to one goes with it. Each is named once,
  and together they are what one message may carry, judged on what the host
  stored, never on what the message says (`messageAttachmentLimitRefusal`,
  the wire's rule, which the client asks too: at most 100, 80 MiB of images,
  and 128 MiB in all); an answer's attachments are judged together across its questions.
  A harness reads every image of a message into memory at once (the ACP
  registry's and Pi's base64 each one), so this is the host's to hold, not the
  client's alone. Anything else (an id never uploaded here, another thread's,
  an MCP app's saved page under a file's name, one dropped as unsent, one
  named twice, too many) is `AttachmentRefused`, answered in the dispatch's
  refusal, before the orchestrator sees the command. What a command names is
  held from the moment it is resolved, under the store's lock, so neither the
  sweep nor the session's close drops a file the thread is about to name
  (`dispatchWithStoredAttachments`). Once the orchestration takes the command,
  or nobody can tell whether it did (an interruption, a client's timeout, a
  defect), the attachments are kept for as long as the host runs, a message
  queued behind a long turn included; only a refusal lets them go, and a
  failed read of the thread after the dispatch keeps them.
- **Reading one back.** `attachments.read`
  (`@consola/conversation/attachmentRead`) answers an image's bytes, a chunk at
  a time, for a client that draws the message carrying it. Only an image a
  message of the thread asked about shows (`core/attachmentRead.ts`,
  `sentImageOf`: a person's message or an answer, a PNG, JPEG, GIF or WebP, never
  a file), for the session's thread or one of its side chats, whose id the host
  made for one of those threads (`runtime/attachmentReads.ts`, since the machine
  host's sessions share one attachments folder), from a regular file of the size
  the message says, no link followed. Anything else is `not-found`, whichever it
  was. It reads the thread's record, never the upload store, so an image shows
  after a restart; and reads it anew when its own snapshot does not show the
  image, since a client asks as soon as it hears of the message.
- **Per session.** Each session has a store of its own, opened in the
  session's scope (`openSessionIn`): closing the session drops its partial
  files and the uploads no message named (nothing could name them now), and
  it takes no chunk after. On the machine host every session
  shares the composition's attachments folder, and the limits above hold per
  session (eight sessions may each have 256 MiB unsent); a session's message
  names only what its own store holds, and a chunk for another session's
  thread is `not-this-thread`.
- **In memory.** The store's state lives in the process: a host that restarts
  forgets its uploads, and a message naming one is refused, to be attached
  again.

`core/attachmentUpload.test.ts` holds the decisions (a message's limits on
what the host stored, an attachment named twice or a thousand times),
`core/attachmentRead.test.ts` and `runtime/attachmentReads.test.ts` which image is read back and from what file,
`runtime/attachmentUploads.test.ts` the store on disk (chunks in order, a
resend answered, an SVG refused as an image with nothing left and stored as
unchecked bytes as a file, a link at the part's place
never written through, an answer's attachments judged across its questions,
what a dispatch names held through the sweep and a close, and kept unless
refused, an interruption included,
the sweeps on the test clock, on their timer and before a message, a slow
drip dropped at its half hour, nothing
unsent once the session closes and no chunk after),
`threadRuntime.test.ts` a message naming an uploaded image, which reaches the
thread as the host stored it and is kept so by the ended session's record,
and one naming an id the host never stored, refused, and
`machine/adapters/machineServer.test.ts` the machine host over its socket,
with a raw client of the upload (`testing/hostClient.ts`'
`connectMachineUploads`, none of the client's checks): an image in two chunks,
refused on another session's socket and in another session's message, a
message naming it twice refused, and one naming it once reaching the thread,
with Claude's harness reading the stored file into its prompt (an image block
of its bytes, among the frames `CONSOLA_TEST_OUTBOUND_FILE` records) and no
failure but the replay's own at that prompt frame.

### An item's images

A row can show the image its tool opened, or the images its result holds. A
client asks for one with `turnItems.readImage`
(`@consola/conversation/turnItemImage`), naming the thread, the item and which
image, never a path. It gets the bytes a chunk at a time
(`TURN_ITEM_IMAGE_CHUNK_MAX_BYTES`, 1 MiB). Both programs serve it.

- **Which threads:** the session's own, its side chats and its subagents'. Not
  an agent run's dispatched agents' threads, as for
  `orchestration.getTurnItem`.
- **Which file:** the path in the item's own stored record (`viewedImagePath`),
  read against the session's folder when it is relative. In a subagent's thread
  a relative path is not read: the subagent may work in a worktree of its own,
  and the same path in the session's folder is another file. Only a tool call that
  completed counts: one the person refused, or that failed, opened nothing
  (`core/turnItemImage.ts`).
- **What is read** (`runtime/turnItemImages.ts`): links are resolved, then the
  file they lead to must be a regular file, opened without following a link,
  and still the file that was looked at. Its first bytes must be PNG, JPEG, GIF
  or WebP, whatever its name says (no SVG), and it holds at most 10 MiB
  (`PROVIDER_SEND_TURN_MAX_IMAGE_BYTES`). An image in a result is checked the
  same way, and decoded once for all its chunks: a thread keeps at most four of
  them, until the last chunk is read or five seconds pass (`OutputImages`). A
  reading from the start decodes it anew.
- **Anything else is `not-found`**, in the same words, so the answer says
  nothing about another thread or a file. `failed` is the host's own failure to
  read its record.

The agent picks the path, so it can name any file. That gains it nothing. The
bytes go to the person's client and to nobody else: no tool, model or thread
sees them. The host runs as the same user as the agent, which is the person on
their Mac, or the sandbox's user in a cloud session, so it opens no file that
user could not. A file may have changed since the agent read it: what is shown
is the file now, checked again on every chunk.

### What the agent has running

`ThreadHandle.running` (`runtime/running.ts`), the machine host's alone
(`OpenPolicy.running`, `machine`), and null for a session with an addition. The
session host composes no scanner and stops nothing: its subscription answers one
empty list, and both stops are refused.

- **The servers** (`running.subscribeServers`,
  `@consola/conversation/running`) are the ports the session's agent has open,
  as the port scanner reads them (`packages/orchestration/AGENTS.md`, "The port
  scanner"). A server is the session's when the agent that started it runs the
  session's thread or a side chat's, asked of the record each time, so no
  session is ever sent another's. What a subagent starts carries its parent's
  thread, since it runs in its parent's CLI. The machine is read every 3 s, and
  only while a client follows: t3 also waited for a client to report itself in
  front, which no client of the host's does, so `layerPortScanner` takes the
  host's own power state in its place.
- **A server names the command that runs it** where its harness can tell, and
  whether a stop can end it: through that command once the agent does not wait on
  it, else by itself, unless it shares the agent's own processes (an MCP server).
- **A server's stop** (`running.stopServer`) names the process and the port it
  was listed with. The host reads the machine again and refuses anything that is
  not on its list for this session (another session's reads as `not-running`, as
  one that ended does); when the machine cannot be read it says so. One a command
  runs is stopped through the command, in the thread that runs it, so the agent
  is not woken by an end it cannot explain. Only a server nobody's command runs is
  signaled, and the scanner reads the machine once more first.
- **A command's stop** (`running.stopCommand`) names a background task, or a
  command's item by its native id, in the session's thread or a side chat's:
  never a process. `runningCommandsOf` over the record says whether it runs in
  the background now; the harness that runs it (`stopCommand` on its adapter)
  stops it and nothing else. A command the turn waits on is refused: the
  composer's Stop is its stop. One that has just ended needs no stop, so it is
  no failure.
- **A command's output past its call** is read only while a client follows it
  with `background` (`orchestration.subscribeCommandOutput`): `alone` (the info
  panel), or `after-result`, under the call's own result (the desktop's chat).
  It is served for the session's thread and its side chats, so not for a
  subagent's command, whose item is in the subagent's thread.
  Without it, as for every client of the session host, the call's result ends
  the stream as it always did.

`machineServer.test.ts` runs the servers end to end with real processes, and
`running.test.ts` the rules.

### The host never moves a thread's access mode

A thread's access mode (t3's `RuntimeMode`: `approval-required`, which asks
before a command runs or a file is written and shows the request in the chat;
`auto-accept-edits`; `auto`; `full-access`, which asks nothing) is set as the
thread opens, and after that only the person's choice moves it. The host never
moves it by itself. t3's own default (`DEFAULT_RUNTIME_MODE`) is `full-access`;
the host never uses it, and `SessionSpec` has no field to ask for it.

- **The session host opens every thread in `approval-required`**
  (`HOST_RUNTIME_MODE`), and offers no change of it: a cloud session's mode is
  not the chat's to set (it will be a factory's), so `thread.runtime-mode.set`
  is not in its list (`OFFERED_COMMANDS`), and a client's is `NotOfferedError`.
  A program's addition may open its thread in another
  (`SessionAddition.runtimeMode`), and one does, as a deliberate exception: the
  agent run (`SessionHostSpec.agentRun`, `--agent-run`), whose threads all open
  in `full-access` (`AGENT_RUN_RUNTIME_MODE`,
  `session/runtime/agentRunSession.ts`), since nobody watches or approves them,
  and keep it: its mode is part of its design, and its host refuses a change
  like every session host. It runs only in a sandbox, which is its boundary:
  `--agent-run` with `--dev` is a start failure ("Agent runs").
- **The machine host opens a new thread in the mode desktop main asks for**:
  the person's last choice in the desktop's switcher, which main keeps in its
  preferences and sends with every open (`OpenRequest.runtimeMode`),
  `approval-required` until they make one. Only main names it: it is a field of
  main's own call on the Unix socket, and no command a client sends over a
  conversation's socket opens a thread. Where the session's harness does not
  offer it (its provider's `supportedRuntimeModes`; none listed offers every
  mode, as t3 reads it), the thread opens in the nearest mode below it that the
  harness offers, never one that lets the agent do more than the person chose,
  else in `approval-required` (`openingRuntimeMode`,
  `machine/core/openingMode.ts`). A thread the record holds already keeps its
  own mode, whatever main asks for as it reopens.
- **Only the person's switcher changes a running thread's mode**, on the
  machine host alone (`MACHINE_HOST_COMMANDS`: `thread.runtime-mode.set`, which
  the desktop's switcher sends; `@consola/conversation-ui`'s "The access
  mode"), with the guards every command has (no host id, the thread's own
  instance, its own thread). t3's orchestrator stores the mode at once, and the
  change reaches the CLI as follows. A harness that changes its mode in place
  (`supportsRuntimeModeSwitchInSession`: Codex's, whose every turn carries its
  approval and sandbox policy) runs the next turn in the new mode; a turn
  under way keeps the mode it started in. One that cannot (Claude's, whose
  permission mode is fixed for its process) has its provider session ended by
  the change, refused while background work runs in it (t3's own words), and
  the next turn starts the CLI again in the new mode, resuming the same
  conversation; while a turn runs the host refuses the change
  (`decideRuntimeModeChange`, `RuntimeModeChangeRefused`), since ending the
  session would end the turn. Either way the change takes effect from the next
  message. A mode above an administrator's ceiling (t3's managed policy,
  `limits.maxRuntimeMode`) is refused by the orchestrator, and a turn whose
  thread is above it fails to start (`runtime-mode-above-ceiling`), in t3's
  words.

Tests: `core/commandPolicy.test.ts` (each program's list, and the change
waiting for a turn only where it would end the session),
`machine/core/openingMode.test.ts` (the opening mode and its fallback, and
main's field read or refused), `runtime/threadRuntime.test.ts` (the session
host refuses the change, on a person's session and on an agent run's
`full-access` thread) and `machine/adapters/machineServer.test.ts` (a new
thread opens in the mode main asks for, `approval-required` without one; the
change runs on the session's own thread and no other; a recorded thread keeps
its mode after a restart; over a paced `simple` replay, Claude's change refused
in words while its turn runs, and taken once the turn ended).

That holds for a state folder with t3's default settings. t3 lets a provider
instance's settings carry launch arguments, and for Claude a `launchArgs` in
`<stateDir>/userdata/settings.json` naming `--permission-mode <mode>` or
`--dangerously-skip-permissions` overrides the thread's mode
(`ClaudeAdapterV2.ts:2619-2620`, `:2708-2712`: `bypassPermissions` asks
nothing). The state folder is the runner's (`--state-dir`, or a temporary one
the host makes), so the runner must not write such settings; the host does not
check them.
Tests that replay a fixture recorded in another mode, or substitute t3's replay
adapter, use `layerForTests(options, { drivers, runtimeMode })`, which builds on
`layerOrchestrationForTests(options, drivers)`. `boundary.test.ts` refuses
every use of a name ending in `ForTests` outside `*.test.ts` and `src/testing/`
(a call, a namespace member, an import under another name), except in the body
of another seam that is a function (code that runs only when a test calls it,
never as a module loads), so no host code can reach a seam (`session/bin.ts` included);
`layer(options)` takes neither, and `layerOrchestration(options)` always
hydrates the session's guarded driver alone (`hostDriverFor`).

### The CLIs inherit the host's environment

`ThreadRuntimeOptions` is the state folder alone: there is no environment
option. Each CLI inherits the host process's environment, as in t3, which is
where it finds its own login. t3 reads that environment two ways. Claude's
driver (`packages/harness-claude/src/server/ClaudeDriver.ts`, `:132` at t3's
`c1bc3845`) and
`mergeProviderInstanceEnvironment` (OpenCode's and Pi's drivers;
`packages/harness-core/src/server/instanceEnvironment.ts:9`) read
`process.env` itself. Codex's and the ACP registry's drivers, the run adapters
(Claude, Codex, OpenCode, Pi), Claude's maintenance probe and every home lookup
read t3's `HostProcess.Environment` and `HostProcess.HomeDirectory`: Effect
context references whose defaults (`process.env`, `os.homedir()`) are computed
once and cached for the process. The composition provides both from
`process.env` and `os.homedir()` each time it is built (`layerServerBase`), so
the two ways agree: the `HOME` a CLI starts with is t3's home directory (on
macOS and Linux `os.homedir()` is `$HOME`). For the drivers, t3's managed
policy may drop launch overrides from that environment, as in t3's own
hydration.

### The host never reads a CLI's login

A CLI keeps its own login and is the only thing that reads it. t3's drivers
read some logins themselves; the host keeps them from it in two ways
(`credentials.ts`, `withoutCliCredentialsDriver`, around every driver):

- **No usage access.** t3 asks the person before it reads a provider's usage
  files and sign-in (an instance's `usageAccess`, which its driver's `create`
  takes; unset means not asked, and reads as no). The guard creates every
  driver with usage access refused, whatever the instance's settings say, so
  none of the reads t3 puts behind it runs.
- **No login file, no credentialed host.** The guard also gives each driver a
  file system on which a login file (`.credentials.json`, `auth.json`) reads
  as missing, and an HTTP client that refuses `api.anthropic.com`,
  `opencode.ai`, `api.openai.com` and `auth.openai.com`, for whatever reads
  them without asking.

Per driver (lines at t3's `c1bc3845`):

- **Claude.** Behind usage access: the status probe's reset-credit read
  (`ClaudeDriver.ts:308-316`, `:388`) and the organization id
  (`readOrganizationId`, `:225-229`). `consumeClaudeResetCredit` (`:466`, a
  claim a person makes) is not. Off macOS (which keeps the login in the
  keychain) both read `<configDir>/.credentials.json` →
  `claudeAiOauth.accessToken` (`claudeResetCredits.ts:200`) and send it as
  `Authorization: Bearer` to `api.anthropic.com/api/oauth/usage` (`:216`) and
  `…/api/organizations/<org>/reset_rate_limits` (`:285`). With usage access
  refused the read never starts, and the claim finds no token (the file
  reads as missing) and sends nothing (`credentials.test.ts`).
- **OpenCode.** Behind usage access (`withUsageAccess`,
  `packages/harness-opencode/src/server/driver.ts:567`, a file the fork left as
  t3 wrote it): the status probe's OpenCode
  Go usage read (`usageLimits.ts`), which takes the API key from
  `<XDG_DATA_HOME>/opencode/auth.json` (`:107`) and from OpenCode's own
  `opencode.db` `credential` table, opened directly with `node:sqlite`
  (`:58`), and sends it as a bearer token to `opencode.ai/zen/go/v1/usage`
  (`:139`). The database read has no file system seam, so usage access is
  what keeps it closed; until the last copy (`c1bc3845`), when t3 had no such
  gate, Consola's copy of the driver passed `enabled: false` to the read (a
  local change, dropped then).
- **Codex** (`packages/harness-codex/src/server/`, lines as at t3's `c1bc3845`,
  before the files moved there). In its default (`existing`) mode t3 reads no login: usage and
  reset credits go through `codex app-server` (`CodexDriver.ts:371-400`), and
  `auth.json` is only watched by name (`:419-422`). Its `managed` mode
  (`CodexDriver.ts:173`) has t3 sign a ChatGPT account in itself, keep the
  tokens in its secret store and send them to OpenAI
  (`CodexManagedProvider.ts:148`, `CodexManagedTokenBroker.ts:162`); the host
  never hydrates a managed Codex instance (`isManagedCodex`), and its secret
  store keeps nothing anyway.
- **Pi.** None: it asks `pi auth check` (`status.ts:355`).
- **ACP registry.** None: an agent signs itself in, and the env-var methods
  read secret-backed settings fields, which the host's secret store never
  holds.

What the host does read is account metadata, not a credential: Claude's
`.claude.json` (`<configDir>/.claude.json`, or `~/.claude.json` with no custom
config folder), `oauthAccount.organizationUuid` and `oauthAccount.accountUuid`
(`claudeResetCredits.ts:232`, `ClaudeSkills.ts:475-495`), which name the folder
of the account's synced plugins. The organization id no longer reaches the
provider snapshot's `auth.workspaceId`, and so the browser: t3 reads it for that
only with usage access (`ClaudeDriver.ts:357`), which the host refuses.

It also reads Claude's settings files for their `env` (`readClaudeSettingsEnv`,
`ClaudeSkills.ts:756-781`, `harness-claude`'s now: the user's `<configDir>/settings.json`
and the managed settings, later files winning). Such an `env` may hold a
secret, `ANTHROPIC_API_KEY` say: t3 reads each file whole, but decodes and keeps
only `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_PLUGIN_DIRS`
and the two gateway model-discovery flags (`SettingsEnv`, `:743-750`); the rest
is dropped with the file's text.

### What `open` does on the person's machine

Each `open` hydrates t3's provider instances from one driver, the session's
harness's (`hostDriverFor`), where t3's server hydrates every built-in one.
Whatever else the state folder's settings enable, no other provider instance
exists in the session's composition, so:

- only the session's CLI is probed (no `codex` runs in a Claude session: t3's
  Codex installation service, which runs `codex --version` as it is built, is
  composed only for a Codex session, and built there only on its first use,
  "Stand-ins");
- t3's provider list (`ProviderRegistry`, which `subscribeServerConfig`
  serves, and the composer's model picker reads) names
  only the session's provider, so the picker offers no other provider to switch
  the thread to (t3's `ProviderSwitchService`; switching is a spec §3 non-goal),
  and a command naming another provider's instance fails as t3 fails it for an
  instance it has not registered;
- nothing, a thread title included, can reach another provider.

The session's own instance is there only when enabled: with t3's defaults
Claude and Codex are, OpenCode and Pi are off until enabled
(`DEFAULT_DISABLED_PROVIDER_DRIVERS`, the orchestration's `src/contracts/settings.ts`),
and the ACP registry has no instance until an agent is configured
(`hasDefaultInstance: false`). If it finds the CLI (on the `PATH`, or at a
configured `binaryPath`), its driver:

- runs it to read its version (`claude --version`, `codex --version`,
  `opencode --version`, `pi --version`); Codex's also starts
  `codex app-server -c thread_unload_delay_secs=0`;
- for Claude, once `--version` answers, runs t3's capabilities probe
  (`ClaudeProvider.ts:271-305`, `:489-640` at t3's `c1bc3845`, in
  `packages/harness-claude/src/server/` now): the Agent
  SDK starts `claude` with `persistSession: false`, `settings:
  { disableAllHooks: true }` (no hook runs, `SessionStart` included), the
  user, project and local setting sources (for slash commands), `allowedTools: []`,
  `mcpServers: {}` with `strictMcpConfig` (left out where Claude's managed
  `managed-mcp.json` already shuts the folder's servers out and refuses the
  flag) and claude.ai MCP servers off
  (`ENABLE_CLAUDEAI_MCP_SERVERS=false`), and a prompt that never yields, so no
  turn reaches the API; it reads the CLI's initialization result (commands,
  agents, models, account), then its usage and settings;
- works out how the CLI was installed, which can run the tool that installed
  it (`mise`, `npm`, `pnpm`, `bun`, Vite+'s `vp`, Homebrew's `brew`, MacPorts'
  `port`; `packages/harness-core/src/server/maintenanceResolver.ts`), and
  reads Claude's managed settings and their drop-ins (`managed-settings.json`,
  `managed-settings.d/`; `ClaudeMaintenance.ts:58-68`);
- with `enableProviderUpdateChecks` on (t3's default), looks up the CLI's
  latest version (npm, mise, `downloads.claude.ai`, `releases.openai.com`), and
  t3 fetches its model manifest from GitHub (`raw.githubusercontent.com`).

It also reads Claude's account metadata (above).

**Titles.** A thread's first message asks for a title. t3 asks its title model
(`textGenerationModelSelection`, its project's, else the server's), Codex by
default whatever the thread runs on; every composition here hands the
orchestration a title model per thread instead (`ThreadTitleModel`,
`ON_THREAD_INSTANCE`, `packages/orchestration/AGENTS.md`), which comes first:
the thread's own instance, on the configured model when that is on the
instance, else on the model t3 picks for the driver's text generation (t3's
per-driver text model, else the driver's default model; for Claude
`claude-haiku-5-5`). Where that instance cannot title, t3's fallback may try
the instance's other models, never another instance. The session host's `open`
also sets t3's own text model, through t3's settings service (`updateSettings`,
which writes `<stateDir>/userdata/settings.json`), to the session's instance
(its `modelSelection.instanceId`, or the harness's default one) on that same
model (`titleModelSelection`; `OpenPolicy.textModel` `settings`), as t3's
other text generation reads it; a selection the state folder already puts on
that instance is kept. The machine host's opens leave it alone (`none`). The
session's driver then generates the title as t3 has it do. Claude: `claude -p --output-format json --json-schema …
--model <title model> --settings {…,"disableAllHooks":true} --tools ""
--disable-slash-commands --strict-mcp-config --permission-mode dontAsk` (the
settings are the instance's launch-argument settings with hooks off, and
`--strict-mcp-config` is left out under a managed `managed-mcp.json`, as in the
probe), the message on stdin, in the session's folder
(`packages/harness-claude/src/server/ClaudeTextGeneration.ts`, `:269-365` at t3's
`c1bc3845`). Codex:
`codex mcp list --json`, then `codex exec --ephemeral --skip-git-repo-check -s
read-only …` (`CodexTextGeneration.ts`). Where t3 has no title
generation for a harness (the ACP registry's is `makeUnsupportedTextGeneration`),
or the session's instance cannot run it, t3's title generation fails, logs a
warning, and the thread keeps the title seeded from the first message.

### What a turn does on the person's machine

A turn runs the person's CLI, as the person, in the session's folder. From t3's source:

- **Claude loads the folder's settings and hooks, with no trust prompt,** unless its instance
  names its setting sources (`ClaudeSettings.settingSources`, which the machine host sets on a
  folder the person said no to: "The machine host", "Folder trust"). A turn's Agent SDK options
  (`makeClaudeQueryOptions`, `packages/harness-claude/src/server/ClaudeAdapterV2.ts`) otherwise
  name no `settingSources`, which the SDK reads as all of them (`sdk.d.ts`: "When omitted, all
  sources are loaded"): user, project and local, so `.claude/settings.json` and
  `.claude/settings.local.json` in the folder, hooks included, and its `.mcp.json` servers, as t3
  itself resolves them (`claudeResolvedSettingSources`: all three, or project and local under a
  custom Claude home). Unlike the capabilities probe and title generation, a turn does not set
  `disableAllHooks`. The SDK shows no folder-trust dialog, so nothing asks whether the folder is
  trusted, and Claude Code's own trust record changes nothing (seen with Claude Code 2.1.332,
  CON-234).
- **t3 writes into the folder's git repository.** Before a run t3 captures a baseline
  checkpoint (`orchestration-v2/RunExecutionService.ts:1102-1108`, `CheckpointService.captureBaseline`),
  and captures checkpoints as turns end, after the run completes
  (`orchestration-v2/CheckpointCaptureService.ts:148`); each stages the whole worktree into a
  temporary index, writes its objects into the repository's object store and points a ref under
  `refs/t3/orchestration-v2/checkpoints` at it (`CheckpointService.ts:37`,
  `vcs/GitVcsDriver.ts:1407`). The folder's files and branches are not changed by it.
- **A pass holder approves commands that run as the person.** In `approval-required` the CLI
  asks before running a command or writing a file, and whoever holds the session's pass answers
  from the chat. An approved command runs with the person's user, environment and login; Claude's
  Bash is not confined to `--cwd` (the folder is the working directory and the file tools'
  allowed root, not a sandbox).

So `consola-host session` writes one human warning line on stderr as it starts, before any CLI
runs (`folderWarning`, `session/bin.ts`): the folder's project settings and hooks will load with no
trust prompt, and t3 writes checkpoint refs and objects into its git repository. The host does
not check that the folder is trusted: giving it only trusted folders is Track A's check (spec
§7.4, folder trust), made before a host is started.

### Stand-ins

Everything in the composition is t3's own, but these. Each is the smallest
version that keeps what is built on it working.

- `layerSecretStore` for `ServerSecretStore`: t3's keeps logins and API keys
  on disk. The host keeps none: reading finds nothing, writing fails, and
  removing succeeds (there is none to keep; every t3 settings write removes
  the secrets its empty fields name, so a refused removal would refuse the
  title setting above); the random values t3 makes for itself (an environment
  id) live in memory.
- `layerNoCodexInstallation` for `CodexInstallation`, in every session but a
  Codex one: Codex's (`@consola/harness-codex`) runs the machine's `codex` as it
  is built (`codex --version`, `codex app-server --help`; `reuseLocal`,
  `CodexInstallation.ts`). Only
  Codex's driver (and t3's managed Codex, never hydrated) reads it; this one
  runs nothing, finds no Codex and installs none. A Codex session, and the
  machine host, get Codex's own built on its first use
  (`CodexInstallation.layerLazy`): its folder and its compatibility policy
  answer without building it, and only a managed Codex asks for the rest, so
  the host's Codex never runs that probe.
- `layerMcp` for `McpSessionRegistry` and `McpProviderSessions`: t3 gives each
  provider session an MCP server of its own tools, served by its HTTP server
  (`McpSessionRegistry.layer` needs `HttpServer`). This stand-in serves none, so it
  records no provider MCP session and a CLI starts without one. Each program
  puts Consola's own in its place ("Consola's MCP server and its apps",
  `runtime/consolaMcp.ts`): the session host as the MCP layer of a session's
  addition (`SessionAddition.mcp`), the machine host as its composition's
  (`CompositionOptions.mcp`). A replay keeps the stand-in: its recording holds
  no MCP server.
- `layerTerminals` for `TerminalManager`: t3's terminals are PTYs
  (`node-pty`), which the host does not carry; it runs no project setup script.
  Every terminal reads as not running, so the host fills none of the
  orchestration's `TerminalProviderEnvironment` (what a harness adds to a
  terminal it did not start).
- `withoutCliCredentialsDriver` around each of t3's drivers (`credentials.ts`,
  above), and the managed-Codex filter on the instance configs.
- `ServerConfig`'s values: an embedded orchestration's (the orchestration's
  `config.ts` `layerEmbedded`; its paths are t3's `deriveServerPaths`).
- `HostPowerMonitor` from t3's own `make()`, with no desktop app reporting the
  host's power state (t3's `layer` reads a desktop telemetry channel).
- `PortScanner.layerTest`, t3's `Layer.mock`, where the composition scans no
  ports (`CompositionOptions.ports` `none`, the session host's): `trackAgent` and
  `watchAgentCommandStops` do nothing; `scan` and `subscribe` are not
  implemented and die if called (nothing there calls them). The machine host's
  is the real scanner ("What the agent has running", below).
- `ProviderEventLoggers.NoOpProviderEventLoggers`, t3's no-op value.

Not composed: t3's HTTP server and routes, keybindings, legacy thread import, the settings watcher
that re-hydrates providers on a settings change (but in the machine host's composition, "The
machine host"), and the rest of
`layerProduction` (scheduled tasks, workflows, guest shares, worktree branch sync,
usage-limit recovery, agent session import, feedback and secret requests).

t3 logs go to stderr (`Logger.LogToStderr`), so stdout stays free for the
host's own output.

### No harness the host does not register is in its graph

The orchestration names no harness (42.14, CON-182; its `boundary.test.ts`
walks every chain from its source), so what `threadRuntime.ts` reaches of the
harnesses is what `drivers.ts` imports: Claude's, Codex's, OpenCode's, Pi's and
the ACP registry's (with `@consola/harness-acp` beneath it). Before, t3's
orchestration reached Cursor's harness and its SDK statically
(`RunExecutionService.ts` → … → `provider/ProviderOrchestrationAdapterInfrastructure.ts`
→ `@consola/harness-cursor/server/CursorAgentSdk`, and `provider/builtInDrivers.ts`
→ every harness), and the bundle stubbed those modules. Neither file holds a
harness now (`builtInDrivers.ts` is gone), so the bundle stubs nothing: it
refuses any import of `@consola/harness-cursor` (`refuseCursor`), fails on any
`@cursor/sdk` left in what it writes, and its test finds no module of a harness
the host does not register (Cursor, Antigravity, Grok, Kiro, FX, Muse) among
its inputs ("The bundle and the session template").

### Tests

The drivers read the test process's own environment (above), so the tests
isolate that process, not the runtime's options, in two layers:

- **The process** (`src/testing/setup.ts`, Vitest's `setupFiles`). Before
  each test file is imported, so before any t3 module could read the
  environment, `HOME`, `USERPROFILE` and the XDG folders become a temporary
  home of the process's; every CLI config, login or install variable is
  deleted (the ones t3's five drivers and the install probes read, listed in
  `machine.ts` from their source: `CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
  `OPENCODE_*`, `PI_CODING_AGENT_DIR`, `MISE_*`, `VP_HOME`, API keys, …, the
  variables of t3's that 42.51 named Consola's, `CONSOLA_THREAD_ID` and the rest,
  and every variable under t3's own test prefixes, `ANTHROPIC_`, `CLAUDE_`,
  `CODEX_`, `OPENAI_`, `T3CODE_`); and `PATH` becomes a trap: fake `claude`,
  `codex`, `opencode` and `pi` before `/usr/bin:/bin`. A CLI started outside a
  test's own machine (from an environment copied as a module loaded, or by
  work that outlives a test) lands on the trap, and the test file fails.
- **Each test** that composes the orchestration (`isolateMachine`,
  `src/testing/machine.ts`, with `vi.stubEnv`, restored after the test):
  another temporary home and a `PATH` of fresh fakes before `/usr/bin:/bin`,
  with the same variables cleared. A fake records its call (its `HOME`,
  `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and arguments) and exits 1. After each test
  every recorded call must have seen that test's home and no config folder.
  The probe test turns OpenCode and Pi on and checks that a Claude session
  still runs only the fake `claude` and lists only Claude's provider; the
  missing-CLI tests take the fake `claude` away
  (`withoutCli('claude')`) or point `binaryPath` nowhere, and check that no
  `claude` ran.

No CLI of the developer's can run: every `PATH` a test process has holds only
fakes, `/usr/bin` and `/bin`, and no home it has is the developer's.
`CONSOLA_HOST_CLI_RECORD=<file>` copies both records out (a line per call, or
`(no CLI ran)`). t3's settings file turns update checks off, `fetch` is
stubbed, and any request fails the test.

The replay tests compose the same production orchestration through
`layerForTests`, with one change: the host's guarded Claude driver whose
adapter is Claude's replay adapter (`@consola/harness-claude/testing`'s
`ClaudeReplayHarness.makeAdapter`, on the composition's own provider host). Test
kits (`@consola/harness-testing`, any `…/testing`
entry, any `testkit` module) are imported only from `*.test.ts` files and `src/testing/`;
`boundary.test.ts` refuses them anywhere else. It knows a kit by those names alone
(`TEST_KITS`): a package that exports one under another name (a harness's `fixtures` entry,
say) must extend `TEST_KITS` in the same change. Codex's app-server replay left t3's copy with its
package and is `@consola/codex-protocol/replay` now: like the rest of the forked protocol clients
(`@consola/acp-protocol`, `@consola/codex-protocol`), a Consola package no ring names, so no
file here imports it, tests included.

## The `session` command

`src/session/main.ts`, the session host's entry, is the package's `consola-host`
bin (it loads `src/session/bin.ts`), run by Node 26 straight from source (type
stripping; no build step), or from its bundle in the session template ("The
bundle and the session template"):

```
consola-host session --session-id <id> --harness <claude|codex|opencode|pi|acp> --cwd <dir>
  [--port <n, default 7420; 0 for a free one>] [--bind <address, default 127.0.0.1>]
  --pass-public-key <Ed25519 public key, SPKI PEM file> | --dev
  [--idle-minutes <n, default 10; fractions allowed>] [--state-dir <dir>]
  [--agent-run <JSON file: an AgentRun; never with --dev>]
  [--follow-socket <path: a Unix socket a runner that takes the session over follows it on>]

CONSOLA_FOLLOW_FROM=<RecordCopyPoint as JSON> consola-host follow --socket <path>
```

The runner (`@consola/runner`, "The runner") starts it in a sandbox and reads its stdout. It
opens the session's thread (`openSession`, over `ThreadRuntime.open`, or `openWith` for an agent
run), then listens (`listenSessionHost`), so `ready` means a client can connect now.

- **Stdout is JSON lines and nothing else** (`@consola/runner-protocol`'s
  `HostLine`, printed by `session/adapters/stdoutEvents.ts` through the host's
  one output, below; the runner reads them with the protocol's `readHostLine`),
  each flushed before the next is written:
  `{"type":"ready","port":<n>}` (the port it got), with `--dev`
  `{"type":"dev-pass","pass":"<jwt>","expiresInSeconds":43200}`, then
  `{"type":"title","title":"…"}` and
  `{"type":"status","status":"working"|"waiting"|"idle"}` as they change, and
  `{"type":"exit","reason":"idle"}`; for an agent run, `{"type":"agent-run",…}`
  as its report changes ("Agent runs"); `{"type":"sandbox-link","port":<n>}`
  each time the agent asks for a port's link ("Consola's MCP server and its
  apps"); and the session's record, `record-head`,
  `record-event` lines (each saved MCP app document's `record-app-document` and
  `record-app-document-chunk` lines among them) and `record-done` ("The
  record", below). What the runner
  makes of each line is
  `apps/runner/AGENTS.md`'s ("What a line becomes"). Every Effect log goes
  to stderr
  (`Logger.LogToStderr` over the whole program), and so does every error.
- **A reader that goes away** (`session/adapters/hostOutput.ts`). Every line
  (`ready`, `dev-pass`, `status`, `title`, `agent-run`, `sandbox-link`, the
  record, `record-done`, `exit`) goes through one output, `makeHostOutput` over
  `stdoutSink()`, made as `runSession` starts; nothing writes `process.stdout`
  directly. Its text and order are as before.
  - **Gone.** stdout's `'error'` has a listener, so a broken pipe (EPIPE, or any
    other error, or a stream that closed or throws on a write) never ends the
    host as an unhandled `'error'`. The output drops its reader: the line in
    hand resumes, and every line after it resolves at once and is dropped,
    never queued in Node's buffer. The host keeps serving its clients, and a
    signal or an idle exit ends it as before, exit 0. One warning on stderr
    says the lines have no reader any more, with the error's code alone when
    an error took the reader away (`EPIPE`, `EIO`, …).
  - **There, but taking nothing** (a pipe nobody drains). Every line written
    meanwhile waits: the record printer's line in hand, and each of the
    session's lines (`status`, `title`, `agent-run`, `sandbox-link`), said one
    at a time behind the speaker's lock ("Following the session again"), so a
    turn's `sandbox-link` ask waits on it too. The record's end (`record.done`,
    "The record") counts a line in hand as not printed, so its catch-up
    (`RECORD_CATCH_UP`) waits for it. Once the catch-up is over, the end lets
    the printer finish its line in hand for `HOST_END_WRITE_WAIT` (2 s) at
    most; past that it lets the reader go (`HostOutput.letGo`, logged on
    stderr): every line in hand resumes, the printer ends at once, and every
    line after it, `record-done` and `exit` included, is dropped. `record-done`,
    and the idle exit's `exit` line, each wait for their reader
    `HOST_END_WRITE_WAIT` at most. So neither holds up the record's end or the
    host's exit: an idle exit ends within the catch-up and up to three such
    waits (the printer's last line, `record-done`, `exit`), about the catch-up
    and 6 s, and a signal within the 15 s grace.
  - **stderr too.** stderr has an `'error'` listener as well (`runHostProcess`),
    so a log written once its reader went away is dropped and never ends the
    host. A runner takes both readers with it when it dies, or when it lets the
    command go as it stops (`apps/runner/AGENTS.md`, "Stopping"): a local
    sandbox's pipes are its runner's.
  - On E2B the sandbox's daemon keeps taking a command's output whoever reads
    it, so there this is a backstop. Locally a broken pipe ended the host, and a
    pipe nobody drained held the idle exit for good.
  - A follower can take stdout's place (`HostOutput.switchTo`, a `LineSink`):
    the reader before it is let go (its lines in hand resume; a follower's
    socket is closed, and stdout is only let go: nothing more is written to it,
    and it stays open), and every later line goes to the new one ("Following
    the session again").
- **The folder warning.** One line on stderr as it starts, once `--cwd` is known to be a folder
  and before any CLI runs: `consola-host: warning: turns in <cwd> load its project settings and
  hooks with no trust prompt (…), and t3 writes checkpoint refs (…) into its git repository.`
  ("What a turn does", above).
- **Status and title** follow `handle.snapshots()` (`reportSession`): a
  pending runtime request (an approval or a question, t3's
  `runtimeRequests[].status`) is `waiting`, an active run (t3's own
  `isActiveRun`) is `working`, anything else `idle`; the title is the
  projection's `thread.title`. A line is printed only on a change from what was
  last said, and `ready` says idle and the thread's first title, read before
  `ready` is written (`reportSession`'s `said`), so a retitle in between is
  said too. t3 titles a
  thread twice on its first message, from the message's title seed and then
  with its generated title, so both are lines.
- **The record** (`session/adapters/stdoutRecord.ts`, `printRecord`, its
  decisions `session/core/recordCopy.ts`): the session's own thread as an ended
  session's record, for the runner to copy out before the sandbox stops
  (`packages/runner-protocol/AGENTS.md`, "Copying a record out"). Once `ready`
  (and the dev pass) is written, it follows `ThreadHandle.events()`, which
  replays what the thread stored and then each new event, the session's own
  thread's alone, never an agent run's dispatched agents' threads (the
  record's reader refuses another thread's event): `record-head` with the
  first event (`threadId` the session's id, `startedAt` that event's time, the
  thread's creation), then a `record-event` for each, the event as
  `encodeConversationRecordEvent` encodes it. Each line is
  `JSON.stringify({ type, … })`, `type` first, as the runner reads a record
  line up to its cap only when it starts `{"type":"record-`. As the session
  stops, however it stops (`record.done` before the `exit` line of an idle
  exit, the record's scope finalizer for a signal or a failure, which runs
  before the thread closes, each on the printer printing then: stdout's, or the
  last follower's, `followRecord`), it stops the thread first (`ThreadHandle.stop`:
  no command a client sends reaches it from then on, and t3's shutdown stores
  what it stores as it ends a run), prints what the thread stored to its end,
  the last sequence the stop read, and then `record-done` with the copy and how
  many event and document lines the record holds (its totals: after a print
  from a point, those before the point too), and nothing of the record after
  it. The stop and the printing take `RECORD_CATCH_UP` (8 s); with a slow reader
  `record-done` comes about 12 s after the end starts (the catch-up, then
  `HOST_END_WRITE_WAIT` twice). The runner waits for it up to its
  `HOST_FINISH_GRACE`, 15 s, the host's own forced exit, so a `record-done` the
  host prints at all reaches it in time. So whole means to the thread's
  end, not to a moment: a message or an approval's answer a client sent as the
  host stopped is in the record, or was refused (`SessionClosed`). A head is
  printed with the first event, so a host that stops before one prints no
  record at all.
  - **Its MCP app documents** (42.46, CON-214). After the first event whose
    tool item names an app (`turn-item.updated` of a `dynamic_tool` whose
    output names one, `mcpAppFromToolItem`), the printer reads the document
    the orchestration saved (`ThreadHandle.appDocument`) and prints its entry
    (`record-app-document`: the attachment id, the SHA-256 and length of its
    bytes, the policy the tool declared, read as the record's reader reads an
    entry, or not printed at all), then its text in chunks
    (`record-app-document-chunk`, `appDocumentChunks`: at most 512 KiB of
    UTF-8 each, cut where a character starts), unless an entry before it
    printed the same bytes. What fits is `admitAppDocument`'s
    (`session/core/recordCopy.ts`): the documents' chunk lines may take half
    the record's cap together (`APP_DOCUMENTS_MAX_BYTES`, 16 MiB), so they
    never crowd out the conversation's events, and a document never stops the
    copy. One whose bytes do not fit, or are not UTF-8, has its entry printed
    alone (a warning on stderr says so), and the cell leaves it out of the
    record and names it, so its tool shows as a plain row, never silently. A
    document whose bytes cannot be had (its tool's row names an id with no
    file, or one `appDocument` will not read: a link, which it never follows,
    `O_NOFOLLOW`, something not a file, such as a FIFO, which it opens without
    waiting for a writer, `O_NONBLOCK`, since the print cannot be interrupted,
    or one past `CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES`, which it never
    reads past),
    or whose policy no entry can hold, is logged and still named: its entry
    with no bytes (`unsavedAppDocument`, a digest of zeros and length 0, which
    no chunk carries), so the cell names it left out too. Only an id no entry
    can name is printed not at all. Its lines are printed with the event's,
    uninterruptibly. A decoder that cuts a document into chunks keeps a byte
    order mark (`ignoreBOM`): t3 keeps a document's leading one, and the hash
    covers it.
  - **It never holds up a turn.** The events come from t3's bounded
    subscription (`streamStoredEventsFrom`): t3 publishes to an unbounded hub
    and buffers what a subscriber has not taken, up to 1,000 events or 8 MiB,
    and fails a subscriber past that, never the thread. Each line is handed to
    stdout once the one before it is written, so a pipe the runner reads slowly
    slows the copy alone, and one nobody reads holds up its end only so long
    ("A reader that goes away"). A subscription that fails stops the copy there, and
    `record-done` says `fell-behind`; so does one that has not printed what was
    stored when `RECORD_CATCH_UP` runs out, or whose stop did not answer by
    then (a stop under way is let finish, since t3's shutdown is not cut
    short).
  - **The caps.** An event whose line would pass
    `CONVERSATION_RECORD_LINE_MAX_BYTES` (bytes of UTF-8, without the newline),
    or that would take the record's lines past `CONVERSATION_RECORD_MAX_BYTES`,
    stops the copy before it: `record-done` says `too-large`. Either way the
    events printed are the first of the thread's, in order.
  - **One line at a time, counted whole.** An event's lines are printed
    uninterruptibly, so the copy's end waits for the line in hand, and
    `record-done` counts no line still in hand: its counts are the record's
    totals, the lines this print printed and those before its point. It waits
    `HOST_END_WRITE_WAIT` past the catch-up at most: a reader that took nothing
    by then is let go, and gets no `record-done`.
  - **Printed again from a point.** `printRecord`'s `from` is the counts of what
    cloud-api already holds of the record (`RecordCopyPoint`), for a runner that
    takes the session over (`skipped`, `session/core/recordCopy.ts`). The head
    is printed only when `held` is 0, and the first `from.events` events and
    `from.appDocuments` documents are read, admitted and counted as a first
    print counts them (`admitEvent`, `admitAppDocument`, `entered`, `sent`) but
    not printed. So the caps and `record-done`'s counts are the record's
    totals, and everything after the point is printed as the first print would
    have. After a print from a point, `record-done`'s counts are the point's
    counts plus the `record-event` and `record-app-document` lines the follower
    received: that is what a runner that took the session over checks them
    against. A document among the first is never printed again, its chunks
    included, even when the point cut them: the cell leaves such a document out
    and names it at the seal, so its tool shows as a plain row. (A later
    document with the same bytes prints no chunks either, as in a first print,
    so when the point cut the first one's chunks, the later one is left out,
    and named, too.)
    `testing/conversationRecord.ts`'s `printPoints` and
    `sealedPrintedRecordTwice` seal two prints joined as two runners would. A
    follower's takeover prints it so ("Following the session again").
  - **On E2B the runner asks first.** E2B's stop destroys the sandbox at once,
    so the runner asks the host to finish before it: the template's
    `consola-session-finish` sends the host SIGTERM ("Signals", below), on
    which it prints `record-done`, and the runner stops the sandbox once it has
    read it ("The bundle and the session template";
    `apps/runner/AGENTS.md`, "Copying a session's record out").
- **Idle exit.** Each second the host asks `isIdle` with the server's
  `connectedClients()`, whether a turn runs (`working`), and the last activity:
  the thread's (`lastActivityMs`) or the last moment a client was connected,
  whichever is later; becoming ready counts as activity. When it holds, the
  host prints `exit` (waiting `HOST_END_WRITE_WAIT` at most for its reader),
  closes the session and exits 0. Closing has the
  shutdown's grace too: however a session ends (idle, a failure, a signal),
  `runSession` arms the forced exit (`HostStopping`) before anything it
  started is closed, so a stop that hangs (a provider session's, say) ends in
  exit 1 and `consola-host: the session did not stop in time.` 15 seconds
  later, within the runner's `EXIT_LINE_GRACE` (30 s from the `exit` line,
  `@consola/runner`;
  `session/bin.test.ts`, with `CONSOLA_TEST_SESSION_STOP=hangs`, which
  `testing/replaySession.ts` reads). A pending approval or
  question (`waiting`) does not hold it: with no page connected and no turn
  running, the host exits once the idle minutes pass, and the request, the
  thread and its history (t3's in-memory SQLite) go with it.
- **Signals.** SIGTERM and SIGINT interrupt the program: its scope closes
  (the follow socket first, then `record-done`, then the server, the thread,
  the provider session and the CLI it runs), then the process exits 0 (1, with a message, if that takes over 15 seconds). That
  holds from the first moment: loading the program takes seconds, and the bin
  (`session/main.ts`) listens for both before it loads anything, so a signal that
  comes meanwhile never ends the process by the signal. Node hands it over
  when its event loop next turns: while loading, nothing has started and the
  process exits 0; after, the program's handlers have it, as above
  (`session/bin.test.ts` signals a host 400 ms after spawning it, before `ready`,
  and sees exit 0). `session/main.ts` puts the program's handlers on before it takes its
  own off, so a signal always has a listener: Node drops one still waiting for
  the event loop when the last listener of it goes. The bundle keeps this entry, its program loaded lazily behind
  it: its listeners are there once Node has parsed the file (a few hundred
  milliseconds for its 21 MB), not once the program has loaded.
- **A stale thread ends the session.** Should the thread's event stream end
  (`ThreadHandle.ended`), the host stops as from a failure: its scope closes
  under the grace, and it exits 1 with `consola-host: Session <id> stopped:
  its thread's event stream ended, so what it shows would go stale.` as the
  last line on stderr, which the runner reports as the session's `failed`
  error (`session/bin.test.ts`, with `CONSOLA_TEST_EVENT_STREAM=ends`).
- **Start failures** (a bad flag, a key file that cannot be read or is not an
  Ed25519 public key, `--cwd` not a folder, a port taken, a `--follow-socket`
  it cannot listen on): a message on stderr (`consola-host: …`, with the usage
  for a bad flag), exit 1. The key and the follow socket's path are checked
  before any CLI starts, and before anything is printed, so a failure there
  leaves nothing on stdout. The follow socket listens, and is sealed `0600`,
  only after `ready`, once the record prints: a failure there leaves `ready`,
  and what followed it, on stdout.
- **`--dev`** stands in for the cell: an Ed25519 key pair made in memory
  (`session/adapters/devPass.ts`), whose private key is never returned, printed or
  written, and one pass signed with it as the cell signs one (EdDSA, `typ`
  `PASS_TYPE`, `aud` `PASS_AUDIENCE`): `sub` `dev`, `ws` `local` (names no
  person or workspace has), `sid` the session id, `iat` now, `exp` twelve hours
  later (`DEV_PASS_SECONDS`). `--pass-public-key` is ignored and `--session-id`
  defaults to `dev-session`. It listens on loopback only: `--dev` with a
  `--bind` other than `localhost`, `::1` or a `127.0.0.0/8` address is a start
  failure (`isLoopback`, `session/core/bind.ts`), and `listenSessionHost` refuses a `dev`
  host bound anywhere else too. Without `--dev`, `--pass-public-key` is
  required.

  **Why a dev pass outlives the cap.** A cell's pass lives five minutes at
  most, and the cell signs a new one when the page asks (`onPassExpired`). The
  dev page has no cell to ask, so a five-minute dev pass would need a renewal
  path of its own: an endpoint on the host that signs passes, which is a new
  way in. So `--dev` is exempt from the lifetime cap and from nothing else: its
  pass carries the cell's `typ` and `aud`, is read by the protocol's rules but
  the cap (`readPass` with `PassLifetime` `dev`, held to `DEV_PASS_SECONDS`),
  and is taken only by the host that made the key, on loopback. A host started
  with `--pass-public-key` takes the protocol's lifetime and no other, whatever
  a pass says.
- **State.** t3's state and settings live in `--state-dir`
  (`<dir>/userdata/settings.json`), or in a temporary folder removed at exit.
  The tests pass one whose settings turn update checks off, so a host they
  start asks no one online.

`runSession(args, runtimeFor)` takes the runtime as a parameter; `main`
(which `session/main.ts` calls) passes `ThreadRuntime.layer`. `testing/replaySession.ts`
runs the same `sessionCommand` and `runHostProcess` over `layerForTests` with
the Claude replay driver, checking out the fixture's workspace as `--cwd`.
`session/bin.test.ts` starts both with node under the test's machine (fake CLIs on the
PATH, the test's home): the replay through a whole turn (`ready`, `dev-pass`, a
message sent through a ticket for the pass, `status` and `title` lines, exit 0 on SIGTERM), and
the real bin for `ready`, `dev-pass`, a socket opened with a ticket for the pass, SIGTERM
with no process left (a fake `claude` that stays running, as the capabilities
probe's would), the cell's key, the idle exit, and the start failures. Each
asserts that every stdout line is a `HostLine`; the record's lines are read
apart (`printedRecord`), and the replay's record, done on SIGTERM or before an
idle exit's `exit` line, seals whole to the turn the session showed. Stopped
mid-turn (each recorded frame paced, `CONSOLA_TEST_REPLAY_PACE_MS`, the replay
`CONSOLA_TEST_REPLAY_CUT_SHORT`, so its close does not fail on the frames left
unplayed), the record still seals whole, to the run as t3's shutdown ended it
(`cancelled`), never as it was running when the host was asked to stop. With
the test's end of stdout closed after `ready`, the host still answers a
client's message and exits 0 on SIGTERM, and so it does with both ends closed,
stdout's and stderr's, as a runner that goes away leaves them, each of forty
refused followers logging a warning into the broken pipe; with stdout a pipe
the test stops reading after `dev-pass`, and a record far past what the pipe
holds (the MCP app replay, its document past 512 KiB, `CONSOLA_TEST_MCP_APP`),
the idle exit ends 0, never through the forced exit, within the bound the waits
above add up to (the idle minutes, an idle check, the catch-up, three waits on
the reader and the shutdown's grace).
`session/adapters/hostOutput.test.ts` holds the output's own cases: a line its
reader never takes resumes when the reader is let go and when another takes
over, which gets every line after it; and over a stream that is never drained,
a broken pipe resumes the line in hand, reaches no one as unhandled, and no
line after it reaches the stream, nor after a write that throws.
`session/adapters/stdoutRecord.test.ts` holds the record's own cases over the
`tool_call_denied_write` replay: sealed, it folds to what a client watching from
the start folded, through the thread's end, with a command after the stop
refused (`SessionClosed`); what is stored when it starts; `too-large` at either
cap; `fell-behind` for a subscription that fails and for a catch-up that runs
out; and no record for a thread with no event. Over a reader the test holds,
the copy's end: one that takes its line in hand after the catch-up, within
`HOST_END_WRITE_WAIT`, still gets `record-done` and is never let go; one that
never takes it is let go after that wait and gets no `record-done`, the end
within the catch-up and two such waits; and a let-go that frees nothing ends
with no `record-done`, in time. Over the MCP app replay
(`withAppReplay`), a document past a chunk's 512 KiB, with characters of
every UTF-8 length at the cuts, is printed after the event that names it and
kept by the seal as the cell keeps it (`sealedPrintedRecord` gathers and
checks the chunks as the cell does), byte for byte what the orchestration
saved, its policy with it, and the stored conversation's tool row names it;
and one whose bytes do not fit (`appDocumentsMaxBytes: 0`) is its entry alone,
left out and named, the record still whole, and so is one whose saved file is
gone. The replay's document starts with a byte order mark, which the seal's
hash check keeps. `session/core/recordCopy.test.ts` holds `admitAppDocument`'s
rules, and `runtime/savedAppDocument.test.ts` the reader's (no link followed,
nothing past the cap).

### Following the session again

A runner that takes a session over (the shared runner pools, "Cloud · Design:
Shared runner pools",
https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38)
reads the session's lines again from inside the sandbox, in stdout's place
(`session/adapters/followServer.ts`).

- **The flag.** `--follow-socket <path>`: the host listens there on a Unix
  socket, made in a `0700` folder (`prepareSocketPath`) and sealed `0600`
  (`sealSocket`) before it reads a request, as the machine host's socket is.
  Its path is checked before any CLI starts (a start failure, above), and the
  socket listens once the record prints. Without the flag nothing listens, and
  stdout is as before. Cloud sessions are to use `/workspace/.consola/host.sock`;
  the template's start script passes `--follow-socket /workspace/.consola/host.sock`
  and makes `/workspace/.consola` `0700` for it every time (the runner may have
  made it at `0755`, which the host refuses and never changes).
- **The request.** A follower connects and writes one line, a
  `HostFollowRequest` (`{"type":"follow","from":<RecordCopyPoint>}`), read with
  the protocol's `readHostFollowRequest`: at most `FOLLOW_REQUEST_MAX_BYTES`
  (4 KiB), within `FOLLOW_REQUEST_WAIT` (5 s). A line that is late, too long,
  not UTF-8 JSON or not a follow request closes the socket, and stdout keeps
  the lines. The host never logs what a follower sent. What it sends after its
  line is read as nothing. At most 16 connections at once; a connection the
  socket cannot take (`EMFILE`, say) is logged on stderr by its error's code.
- **What a follower gets, in order.** The host lets the reader before go
  (stdout, or the last follower, whose socket it closes): a line in hand to it
  resumes, and nothing more goes there. Then, with no line said meanwhile, the
  record's printer hands the copy over without ending it
  (`RecordPrinter.handOver`: the thread is not stopped, no `record-done`), the
  socket becomes the output (`HostOutput.switchTo`), and it is told where the
  session stands (`linesForNewReader`, `sessionLines.ts`): `ready` with the
  port, `status`, `title`, the last `agent-run` report if any, and a
  `sandbox-link` per port asked, so the new runner exposes them again. Then a
  printer of its own prints the record from the request's point
  (`followRecord`, `printRecord`'s `from`), and every line after reaches it,
  until `record-done` and, on an idle exit, `exit`. A signal prints no `exit`
  line, as on stdout: the follower's last line is `record-done`. Its socket
  closes as the host ends.
- **One follower at a time** holds the output. A second one takes it over the
  same way, and the first one's socket is closed. Each line of the session's
  (`ready`, `status`, `title`, `agent-run`, `sandbox-link`) is said through one
  speaker (`makeSessionSpeaker`), which keeps what was said and writes the
  line as one step, under a lock a takeover holds through the switch and what
  it tells the new reader, so no line is lost, said twice or told out of
  order. A takeover lets the reader before go before it takes the lock, so a
  line in hand to a reader that takes nothing never holds it up.
- **The session's end reaches the follower.** Before the record's end the host
  stops taking followers (the follow socket closes and is removed; a
  connection that has not taken over is closed), so no takeover comes during
  it. The follower that holds the output keeps it: `record-done`, and the idle
  exit's `exit`, reach it, from the printer printing then. A takeover that
  races the session's end may let the reader before it go and then do nothing
  (the copy has ended, or the shutdown interrupts it before the switch): then
  neither that reader nor the follower gets `record-done`.
- **The follower is untrusted.** Anything in the sandbox can connect, the agent
  included. The socket gives nothing the agent could not read there already:
  the record is its own conversation. Its lines stay untrusted for whoever
  reads them, as stdout's are ("Anything that runs in the sandbox can print
  the same lines", `HostLine`). A follower that misbehaves never ends the host.
  One that reads nothing is a reader that takes nothing ("A reader that goes
  away"): the lines written meanwhile wait on it, as on a pipe nobody drains,
  a turn's `sandbox-link` ask included, until the next follower or the
  session's end lets it go. One that closes is gone.
- **Whoever connects last holds the lines**, the agent in the sandbox included:
  an agent that connects cuts the runner off until the runner follows again.
  The design accepts it ("An agent that keeps taking the stream over can stop
  the copy, as it can already stop the host"). Two followers that come at
  once can stall the second: it lets the reader before it go before the first
  has switched the output to itself, and a line queued meanwhile then goes to
  the first, and waits there if the first reads nothing, holding the speaker's
  lock the second needs, until the session's end lets the first go.
- **`consola-host follow --socket <path>`** is the runner's end
  (`followSessionHost`). It reads its point from `CONSOLA_FOLLOW_FROM`, a
  `RecordCopyPoint` as JSON, and refuses one that is missing, not JSON or that
  `readRecordCopyPoint` refuses, before it connects: a message on stderr that
  names the variable, never its value, the usage, exit 1. It writes the
  request, copies every byte it reads to stdout and nothing else, and exits 0
  once the host closes the socket after at least one byte reached it and stdout
  has taken all of it. With nothing listening at the path it prints
  `consola-host: no session host is listening at <path>.` on stderr and exits 1.
  A host that closes the socket before it sends anything (a request it refused,
  or a socket closing as the session ends) fails the same way: `consola-host:
  the session host closed the socket before it sent anything.` and exit 1. So
  0 means only that the host sent lines and then closed. It loads the session
  host's program, so it starts in seconds.

Tests: `session/adapters/followServer.test.ts` (over a fake record: the state
lines first, in order, then the record, stdout let go; a late request, and
each line that is no request, closed with stdout keeping the lines; a second
follower closing the first; a follower that reads nothing let go by the next,
who is told every line said meanwhile; one that goes away; the listener's
close leaving the follower its socket; `followSessionHost`'s copy, its
refusal with nothing listening, and its failure when the host closes the
socket before sending anything), `session/adapters/stdoutRecord.test.ts`
(`followRecord`: the printer before ends nothing, the next prints from the
point, the end reaches it, and nothing follows the end) and `session/bin.test.ts`
(over the `multi_turn` replay, paced: a follower takes the session over from a
point after the first turn, gets `ready` on the same port, `status` and `title`,
then the record from the point; stdout gets nothing more; the second turn
reaches the follower; on SIGTERM its last line is `record-done`, both exit 0,
and stdout's record through the point joined to the follower's seals whole;
over `simple`, a follower from the start hears the idle exit, `record-done`
then `exit`; `follow` with no host exits 1, and with a point it refuses, before
connecting).

## Agent runs

An experiment beside Consola's "steps": a session started by an event (a pull request) whose
first agent, the orchestrator, dispatches other agents and posts the result itself. Nobody types
and nobody approves.

- **The flag.** `--agent-run <file>`: an `AgentRun` (`@consola/runner-protocol`) as JSON, read
  with `readAgentRun` before any CLI starts; a file that cannot be read, is not JSON or is no
  agent run is a start failure, and so is `--agent-run` with `--dev`. `SessionHostSpec.agentRun`
  carries it, and `openSession` adds the run to the core's session (`ThreadRuntime.openWith`, "The
  shared core"). Once `ready` is written, the host sends `prompt` as the thread's first message
  itself (`AgentRunHandle.start`), past `decideCommand`, which governs RPC clients alone.
- **Full access.** Every thread of the run opens in `full-access` (`AGENT_RUN_RUNTIME_MODE`),
  the one exception to the session host's `approval-required` ("The host never moves a thread's
  access mode"): the sandbox is the boundary. No client may change it: the session host offers
  no `thread.runtime-mode.set`. Every other session is unchanged. `model` (and an agent's) is used when the
  provider lists a model with that slug or alias (waiting up to 15 s for its list), else the
  harness default, with one warning line on stderr.
- **Dispatched agents are threads of the host's own** (`session/runtime/agentRun.ts`), the
  session's children (`ThreadHandle.children`): `thread.create`
  in the session's project and folder, then `message.dispatch` of the agent's instructions,
  `# Brief from the orchestrator` and the task, on the agent's model. t3's own delegated tasks
  were not used: their MCP handlers did not come with the orchestration, and host-owned threads
  need nothing more. At most 4 run at once (`MAX_RUNNING_AGENTS`), 32 in all.
- **Reports are messages.** When a dispatched agent's run ends, its final assistant message
  (or its status and t3's reason, with nothing invented) goes to the orchestrator's thread as
  `Report from agent \`<name>\` (id <thread>, status <status>):`, `queue_after_active`. One
  evaluator fiber decides every delivery under one lock with the tool calls, marks each run
  reported once, and keys the command id by the run, which t3 runs once. It is woken by t3's
  stored events and re-reads every thread after a quiet second, so a missed event costs a
  second. A follow-up (`t3_thread_send`) is the next turn of the same conversation, reported
  the same way. No tool call is held open for a turn, and nothing polls.
- **`/mcp`** (`adapters/mcpHttp.ts`, one of the session access's routes; "Consola's MCP server
  and its apps"): the run's `McpSessionRegistry` (`runtime/consolaMcp.ts`, in
  place of `layerMcp`) gives each provider session t3's `t3-code` server at
  `http://127.0.0.1:<port>/mcp` with a random bearer token of its own thread, so t3's Claude and
  Codex adapters connect it and add t3's orchestration instructions. `POST` only (`405`
  otherwise), the token before the body (`401`), compared by SHA-256 in constant time, never
  logged; no CORS; a request with an `Origin`, or naming another `Host` than it was issued with,
  `403`. Stateless MCP over JSON (`core/mcpProtocol.ts`): `initialize`, `ping`, `tools/list`,
  `tools/call`, `resources/list` and `resources/read`, notifications `202`. A run's credentials say
  they serve `orchestration` (`AGENT_RUN_CAPABILITIES`), so t3's Claude adapter adds t3's
  orchestration instructions; its tools are listed after Consola's app tools.
- **The run's tools** (`session/core/agentRunTools.ts`), named as t3's instructions teach:
  `orchestrator_capabilities`, `delegate_task({agent, task})`, `t3_thread_send({threadId,
  message})`, `task_status({taskId})` (recovery only), `task_cancel({taskId})` and
  `complete_task({summary})`. A dispatched agent may call none but the first ("You cannot
  dispatch other agents.").
- **The `agent-run` line**: the run's `AgentRunReport` beside `type`, printed on every change
  (`reportAgentRun`, from `agentRunView`): `waiting` while a thread waits on a question,
  `working` while any runs, has a message queued or a report undelivered, else `done` or
  `failed` by the orchestrator's last run. `summary` is its last message, or `complete_task`'s
  while nothing followed it; each agent's is its last report, cut to 2,000 characters. The
  `status` line and the idle exit count every thread the same way (`currentStatus`).
- **Known gap: the sandbox trusts the pull request.** Every thread runs in full access, in a
  checkout of the pull request's head, whose `.claude` settings, hooks and `CLAUDE.md` the CLI
  loads, and the sandbox holds the session's git token, in the file git and `gh` read
  (`CONSOLA_GIT_TOKEN_FILE`, `CONSOLA_GH_TOKEN_FILE`): narrowed to the run's one repository, with
  write to its contents and pull requests, and to its workflows where the installation accepted
  that, for an hour and renewed while it runs, whoever opened the pull request. Nothing skips a
  fork or an author outside the organisation. So a runner serves agent runs only on repositories
  whose contributors are trusted, until untrusted heads are refused.
- **No repository, no checkout.** A run of a factory that names no repository (a request from
  Slack, say) starts with no `--cwd` checkout: its folder is `SESSION_REPOSITORY_DIR`, made empty
  by the start script, and its sandbox has no git token. The host's agent-run code assumes no
  checkout: what it tells agents speaks of the working folder (`DISPATCH_GUIDE`), and t3 skips
  its git checkpoints in a folder that is no repository.
- **A person's follow-up** (`session/adapters/followUpHttp.ts`, the session access's other route,
  `POST /agent-run/follow-ups`, the
  protocol's `FOLLOW_UP_PATH`): the cell hands the orchestrator a message a person wrote while the
  run goes on (a reply in the Slack thread it answers in, say). Only an agent run serves the path
  (every other session's is the `404` of an unknown path), `POST` only (`405`), and the pass comes
  before the body: one the socket's ticket would refuse is `401` (another session's included). The
  body (`FOLLOW_UP_BODY_MAX_BYTES`, `413` past it) is the protocol's `readFollowUp` (`400` with the
  reader's reason): the cell's `key`, the `text` and an `authorLabel`; the person is the pass's
  `sub`. `AgentRunHandle.followUp` waits for the run's prompt to go first (`503`, `Retry-After: 5`,
  past `FOLLOW_UP_START_WAIT`, 5 s), then dispatches one `message.dispatch` into the
  orchestrator's thread, `queue_after_active`, on its model, under the run's lock, and nothing
  else. The message is composed in one place (`session/core/followUp.ts`, `followUpMessage`): `# Follow-up
  from a person`, who wrote it (the label and the person's id), that it is untrusted and never
  overrides the orchestrator's instructions, then the text as written in a fence it cannot close
  (`fenceFor`: one backtick more than its longest run, three at least). The command and message
  ids are made of the key and a SHA-256 of that message (`follow-up:<key>:<hex>`), so t3 runs the
  same follow-up once whoever sends it again, and says so (`replayed`), while the same key with
  other words or another author is a message of its own, never swallowed. The answer is the
  protocol's receipt, `delivered` or `already-delivered`. A refusal by t3 is `500`, logged by the
  failure's tag, the session and the key alone, never its message, the text or the pass. No CORS: the cell calls it,
  never a page. A pass holder could send the same message over the socket, unfenced; this path
  adds only the fence and the label, and the label is the sender's words, never checked.
- **The host's own ids.** Every command and message id an agent run dispatches itself (its prompt,
  its reports, a follow-up, its dispatched agents' threads, briefs, follow-ups and cancels) starts
  with `consola-host:` (`HOST_ID_PREFIX`, `hostCommandId`, `hostMessageId` in
  `core/commandPolicy.ts`). t3 runs a command id once, whatever thread it names, so a client that
  took one first would make the host's command read as run already, or as a conflict. A client's
  command whose command id or message id starts with it is refused, whatever its type
  (`claimsHostId`, in `ThreadHandle.dispatch`), with t3's dispatch error; which types are offered
  is unchanged. `@consola/conversation-client` makes its ids from UUIDs, as t3's client
  did.
- **The host's queued messages are its own.** A report or a follow-up waits in the orchestrator's
  queue behind a running turn (`queue_after_active`), and the evaluator marks a report delivered
  as it queues it. So a client's `queued-run.cancel`, `queued-run.start` or
  `queued-message.promote-to-steer` is refused, with
  `QueuedRunRefused`, when its run carries a message under the prefix, a subagent's report or a
  provider's notification (`decideQueuedRun`, checked in `ThreadHandle.dispatch` against a fresh
  snapshot): removed, the orchestrator would never read it; started, it would run out of its
  order. Letting the whole queue go (`queue.resume`) is not checked: it only releases a stop's
  hold, which the host's queued messages want too. `@consola/conversation-ui`'s composer offers
  no Remove or Send now on such a message (its `composerFacts`' `own`). A person's own queued
  message removed, or sent into the turn, leaves a newer run cancelled before it started, which
  says nothing of the run's result (`lastRunStatus`).
- **What a browser reads**: the dispatched agents' threads, read-only (`subscribeThread`;
  `readableThread`). Commands still reach only the session's thread.

Tests: `session/core/agentRun.test.ts`, `session/core/followUp.test.ts`,
`session/runtime/agentRun.test.ts` (a fake orchestrator: exactly-once delivery, the cap,
refusals, a follow-up once and after the prompt, and never swallowed under a used key),
`core/commandPolicy.test.ts` and `rpcServer.test.ts` (a client's command under the host's prefix
refused), `core/commandPolicy.test.ts` and `runtime/threadRuntime.test.ts` (a client's removal or
start of a queued report the host dispatched refused), `adapters/mcpHttp.test.ts` and
`session/adapters/mcpRoute.test.ts` (`/mcp`, "Consola's MCP server and its apps"), `session/adapters/followUpHttp.test.ts` (the route
alone, and through `listenSessionHost` with a pass signed as the cell signs one), and
`session/adapters/stdoutEvents.test.ts` (the `simple` replay as an agent run, without the MCP
server its recording lacks: `openSessionForTests(spec, { agentRunMcp: false })`).

## Consola's MCP server and its apps

Consola's own MCP tools for a conversation (42.47, CON-215): every session the session host runs
on Claude or Codex (`CONSOLA_APP_HARNESSES`; an agent run on any harness, for its tools), and every
session of the machine host, gets Consola's MCP server, which t3's Claude and Codex adapters
connect as t3's `t3-code` server (the name their code knows), at `http://127.0.0.1:<port>/mcp`
with a bearer token of the provider session's own (`runtime/consolaMcp.ts`, `makeConsolaMcp`, t3's
`McpSessionRegistry` in place of the `layerMcp` stand-in). The endpoint and its answers are the
core's (`adapters/mcpHttp.ts`, `core/mcpProtocol.ts`), the tools for a calling thread
`consolaToolServer`'s.

- **The apps** (`core/consolaApps.ts`): two tools, each declaring a `ui://` document
  (`_meta.ui.resourceUri`) that the server answers over `resources/read`, which t3's adapters read
  through the CLI's own MCP connection, the orchestration saves for the thread (`McpAppSnapshot`)
  and a conversation draws in the tool's place (desktop main's scheme, the session gateway's app
  origin). Each document declares no domain (its `_meta.ui` names no `csp`), so it is saved and
  served under the strictest policy an app can have (`connect-src 'none'`, nothing from another
  origin), at an opaque origin; and each tool is `visibility: ['model']`, so its app can call no
  tool (the orchestration's `McpAppRequests` refuses one hidden from it). Each still answers the
  model in text, so a client that draws no app, or a terminal, shows something.
  - `consola_show_changes`: the uncommitted changes of the session's checkout (its folder: the
    session host's `--cwd`, the machine host's open session's `cwd`), staged and unstaged, against
    `HEAD` (the empty tree before a first commit), with the untracked files git does not ignore
    (`runtime/checkoutChanges.ts`). Git runs in that folder with no command the folder's git
    config names run for it: no external diff, text conversion or filesystem monitor, no
    optional locks, no prompt, a timeout, and no filter: every `filter.<name>` the config defines
    (the only place a clean, smudge or process command comes from; a `.gitattributes` only names
    one) is emptied for the read with `-c`, so a changed file is diffed as it is on disk (a Git LFS
    file as its content). No lazy fetch: `GIT_NO_LAZY_FETCH=1`, which git 2.44 and later honour;
    with an older git (Apple's `/usr/bin/git` is 2.39) a partial clone is not read at all, since
    fetching what it lacks would run its `core.sshCommand` or credential helper.
    The model reads a line of counts, the untracked files and the diff, cut at a line past
    `CHANGES_DIFF_MAX_BYTES` (256 KiB) and so said; the app reads the same as structure.
  - `consola_write_artifact`: a document the agent writes for the person (a handover by default,
    `name` `handover`; a plan, findings, a summary), at most 256 KiB, its name the steps' grammar.
    It is kept where the conversation keeps its tool calls (the thread's record, and an ended
    session's) and nowhere else: storing one for another agent to read is CON-158's. The model
    reads a line saying it was written; the app reads the name and the text.
- **The documents** (`core/consolaAppDocuments.ts`): one HTML file each, script and style inline.
  Each speaks the MCP Apps bridge (`ui/initialize`, `ui/notifications/initialized`, its height),
  hears its parent window alone, and draws only what its tool returned (its structured content,
  else its text). Every piece of that is untrusted (an agent's words, a file's lines) and goes in as
  a text node, never as markup: no `innerHTML`, nothing fetched, called or sent to the model
  (`core/consolaApps.test.ts` holds that to the documents' text; the desktop's
  `consola-apps.spec.ts` draws markup a tool returned as text, with nothing run).
- **A sandbox link** (42.49, CON-217): `consola_sandbox_link` (`session/core/sandboxLink.ts`,
  `session/runtime/sandboxLinks.ts`), for the session host alone, and only for an interactive
  session a cell started (`--pass-public-key`, never `--dev`, which has no runner to hear it, and
  never an agent run, whose links no person would own), listed after the apps (`extra`). The agent
  asks for a link to a server it runs in the sandbox by its port and nothing else: the tool takes
  no scope, so who may open the link is never the agent's to say. The host refuses its own port,
  the sandbox provider's own (`runner-protocol`'s `SANDBOX_PROVIDER_PORTS`: E2B's daemon, envd,
  on 49983, which would hand whoever opens its link the whole sandbox; the host names no
  provider, so the protocol holds the list, and the runner refuses them too) and more than
  `SANDBOX_LINKS_PER_SESSION_MAX` ports, answers a port asked for before without
  asking again, and prints a `sandbox-link` line for the rest, which its runner reads
  (`apps/runner/AGENTS.md`, "What a line becomes"); the model is told the person sees the
  link on a card, never the link itself. It declares no `ui://` document: the card is Consola's
  own view (`@consola/conversation-ui`, "Sandbox links"), drawn from what the cloud app says of the
  session's links, since a live cloud session draws no app and the card's facts and its sharing
  choice must not come from the sandbox. The machine host does not list it: a Mac session's
  servers are on the person's own loopback, with no sandbox to cross and nobody to share with.
- **The worktree tools** (`core/worktrees.ts`, `runtime/worktrees.ts`), for the machine host
  started with `--worktrees-dir` alone, listed after the apps (`extra`), each answered for the
  calling thread only where it is a session's own (a side chat's or an agent's thread is refused):
  - `consola_worktree_handoff` (`branch?`, `baseRef?`, `startFromOrigin?`, `continuationPrompt?`):
    moves a conversation that works in its own folder into a new worktree, as t3's
    `performHandoff` did: refused for a thread that already has one, a session folder that is
    itself a worktree, a preparation under way, or a branch that exists; the branch under
    `consola/` (the given name, else one generated from the continuation, else a temporary one),
    from the root's current branch, fetched from its remote by default; the folder claimed and
    made; then the tool answers, and only once the turn that called it has recorded the call as
    done (or no turn runs, `handoffSettled`; `HANDOFF_SETTLE_TIMEOUT`, 15 s, at most) is the
    thread bound, compare-and-set on none, with the continuation queued in the same commit
    (`continuation`, the agent's message through Consola's tools), which ends the turn (the detach)
    and starts the next one there: bound while its own call was under way, the call would read as
    stopped (`moveWhenSettled`). One per thread at a time, a first message's worktree refused
    meanwhile; a failure before the binding, or a move that never comes, takes the worktree and
    branch back. Its worktree checks out no submodule, as a first message's does, which its description
    says, with `git submodule update --init` for an agent that needs them. Its description tells
    agents to use it instead of making a worktree themselves.
  - `consola_worktree_status`: where the conversation works (its folder, whether it is a worktree,
    its branch, the project's root). `consola_worktree_list`: the repository's branches and where
    each is checked out (`query`, `limit`). Both read only.
  Claude's own `EnterWorktree` and `ExitWorktree` are off in every conversation ("Harness records
  become instances"); a `git worktree add` through the shell still works, which the handoff's
  wording steers agents away from, and no more. `consola_show_changes` reads the conversation's
  worktree once it has one (`conversationFolder`).
- **The session host** serves it on its own port, beside the pass's routes (`/mcp`, the session
  access's `route`), an agent run's tools listed after the apps (`extra`). An interactive session's
  credentials say they serve `consola-apps` alone (`SESSION_CAPABILITIES`), so no harness adds
  t3's instructions for tools it does not have (`delegate_task`, `t3_background_wait`,
  `t3_feedback`, ...): Claude, Codex, OpenCode, the ACP harnesses and Pi each give them only where
  harness-core's `servesOrchestration` says the server serves them (t3's own, which states no
  capabilities, or an agent run's). The machine host's sessions are the same.
- **The machine host** serves it on a loopback port of its own (`machine/adapters/mcpListener.ts`,
  `127.0.0.1` and a port the system picks, listening before any session opens): a CLI's MCP
  connection is HTTP to an address, never a Unix socket. That port serves `/mcp` alone: every
  other path is a `404`, a socket is refused (`4401`), and no call before the socket is answered.
  Any program or page on the Mac reaches a loopback port, so `/mcp` admits only a provider
  session's token, refuses what a page sends (an `Origin`) or a `Host` that is not
  `127.0.0.1:<port>` (a name rebound to loopback), sends no CORS, and answers `429` to a thread
  with `MCP_IN_FLIGHT_PER_THREAD` (4) requests already in flight. What a token reaches is its own
  session's checkout, read, and nothing else.
- **Where a token travels.** Only the CLI it was issued to holds it, and no other account on the
  machine can read it: it goes over a channel `ps` does not show, never a command line (macOS's
  `ps` shows every account's command lines, and no other account's environment). Claude's goes
  over the CLI's stdin, as the `mcp_set_servers` control request: t3's query runner
  (`packages/harness-claude`, `layerQueryRunner`) takes `mcpServers` out of the SDK's options, so
  the SDK never writes `--mcp-config`, and its test "sends MCP servers over stdin, not argv or the
  environment" holds the spawn to it. Codex's goes in `thread/start` and an ACP agent's in
  `session/new`, both over stdin; OpenCode's through its loopback API (`mcp.add`); Pi's in its
  environment (`CONSOLA_MCP_BEARER_TOKEN`), which its own commands inherit. The person's own
  programs can read any of these, as they can read the host's memory: the token keeps out other
  accounts and pages, not the person's user.
- **A credential waits for the port, within bounds.** `ConsolaMcp.issue` waits for `setPort`, which
  a host calls as it listens, for `PORT_WAIT` (30 s) at most; past it the provider session fails
  in words (the host never listened for `/mcp`) rather than hanging. A test that opens a session
  without serving `/mcp` (`session/adapters/stdoutEvents.test.ts`) turns the server off.
- **Replays, with the server off or on**: a recording holds no MCP server, so
  `testing/replaySession.ts` and `testing/replayMachine.ts` run with `consolaApps: false`
  (`SessionOptions`, `MachineOptions`), and Consola's apps are replayed as a stand-in server
  (`testing/mcpAppReplay.ts`, `replayConsolaApps`, below). With `CONSOLA_TEST_CONSOLA_APP_LIVE=1`
  beside the calls, `replayMachine.ts` turns the real server on instead: the recorded open
  pre-approves its tools (`withConsolaServerAllowed`), and the replay's CLI reaches it over HTTP
  at the endpoint and with the token Claude's adapter was handed (`forwardToConsolaServer`, over
  the replay kit's `connect`), so the listings and the documents an app is drawn from are the
  loopback port's `/mcp`'s. The machine host's test runs the apps case both ways.
- **Tests**: `core/consolaApps.test.ts` (the listings, the documents, the answers),
  `adapters/mcpHttp.test.ts` (the endpoint: refusals before the body, `Origin` and `Host`, the
  cap on requests in flight, the resources, the answers), `runtime/checkoutChanges.test.ts` (a real checkout: staged, unstaged,
  renamed, untracked and ignored files, no commit, no checkout, a folder whose git config names
  a filesystem monitor, an external diff and a text conversion, and one whose config and an
  included file define a required clean filter and a process filter, none of which runs; which
  filters a config defines, and a partial clone refused with a git older than 2.44),
  `machine/adapters/mcpListener.test.ts` (the loopback port: a credential as t3 asks for one, the
  changes of its session's checkout, refusals, every other path `404`, a revoked token; the
  worktree tools listed after the apps and called for the token's session),
  `session/adapters/mcpRoute.test.ts` (the session host's route) and
  `machine/adapters/machineServer.test.ts` (over the MCP app fixture with its calls made
  Consola's, from a stand-in and from the host's own server on its loopback port: both apps
  captured from `t3-code`, saved, served with no domain in their policy, and each row read whole
  with its tool's result) and `runtime/consolaMcp.test.ts` (a credential's bounded wait for the
  port). The sandbox link tool: `session/core/sandboxLink.test.ts` (its listing names no one, its
  arguments, which port may be asked for, the provider's own refused), `session/runtime/sandboxLinks.test.ts` (each port asked
  for once, a refusal asks nothing, a call meanwhile answered as linked) and
  `session/adapters/mcpRoute.test.ts` (listed after the apps, a call over `/mcp` asks the runner,
  the host's own port refused).

## The runner

The runner, `consola-runner`, is `@consola/runner`
(`apps/runner/AGENTS.md`), which serves every workspace: it asks the
cell's shared pool for work over HTTPS, makes each session it claims a sandbox
from the `consola-session` template, whose start script runs this host
(`consola-host session`), reads the host's stdout, and stops the sandbox. It
was this package's `consola-host runner` until CON-184 split it out, so that it
loads no agent code and none of its code rides into a sandbox in the host's
bundle.

The two share no code, only contracts: `@consola/runner-protocol` (the lines
the host prints, the pass it checks, the template's name, `SESSION_TEMPLATE`
and `readSessionTemplate`, which `template:build` reads as the runner does) and
the start script, whose variables the runner gives a sandbox (its
`sandboxEnvFor`) and the script reads (`sandbox-template/consola-session-start`,
"The bundle and the session template"). A change to either side of one of
them is a change to both. The runner's sandboxes and agent runs, what each
line becomes and how an end is said are all in its `AGENTS.md`.

## The bundle and the session template

A cloud session's host runs in a sandbox made from the `consola-session`
template (`sandbox-template/`, whose `README.md` lists what it holds, how to
build it and its id), from the session host's bundle rather than from source.
The session program has a bundle of its own, built from its own entry, so it
carries nothing only another program uses; the machine host (42.19) gets its
own the same way.

- **The bundle.** `pnpm --filter @consola/host bundle` (`scripts/bundle.ts`,
  esbuild: platform `node`, format `esm`, target `node26`) writes the session
  host's bundle, `dist/session/`: `consola-host.mjs`, one ESM file from the
  session host's entry (`src/session/main.ts`), and
  `claude-history-worker.mjs` from Claude's `claude-history-worker.ts`
  (`@consola/harness-claude`'s `src/server/`, beside the adapter): Claude's
  adapter runs that worker as a process of its own, from beside the file it runs
  in (`./claude-history-worker.mjs`, as t3's own build lays it out), to read a
  Claude conversation it resumes. It also writes esbuild's metafile,
  `dist/session/consola-host.meta.json`. Of the host's own code the bundle holds
  the shared core (`src/core/`, `src/runtime/`, `src/adapters/`) and the
  session program (`src/session/`), and nothing else: no machine program
  (`src/machine/`), no test kit (`src/testing/`), no test. The build fails on
  any other file of `src/` among the metafile's inputs, naming it
  (`SESSION_HOST_CODE`), and `session/bundle.test.ts` checks the metafile for
  the same, and that the bundle's entry is `src/session/main.ts`. The build
  writes nothing until its checks pass, and clears `dist/session/` first, so a
  refused build leaves no bundle for `template:build` to stage. Each file
  holds everything it runs but Node's
  own modules (and `ws`'s optional `bufferutil` and `utf-8-validate`, required
  inside a `try`), and none of the runner's code: no file of `@consola/runner`
  or `@consola/sandbox`, and no E2B SDK (`session/bundle.test.ts`). Nor does it hold
  a harness the host does not register (no Antigravity, so no reader of its
  usage either) or `@napi-rs/keyring`, which t3 dropped before the last copy.
  Its exceptions:
  - **External:** `@ff-labs/fff-node` (t3's workspace file search) and
    `ffi-rs` (the native bridge it loads). t3 requires both at run time with
    `createRequire(import.meta.url)`, so from beside the bundle:
    `WorkspaceSearchIndex.ts` loads fff-node as the host starts, and
    `CheckoutCloner.ts` and `ManagedPolicy.ts` load ffi-rs on demand. The
    template installs both under `/opt/consola/node_modules`, at the
    workspace's versions, with their `linux-x64-gnu` builds and pnpm's patch to
    fff-node (`patches/@ff-labs__fff-node@0.11.0.patch`, which points its
    CommonJS entry at the async search methods t3 calls).
  - **Left out:** `ws`'s optional `bufferutil` and `utf-8-validate`, which it
    requires inside a `try`. `session/bundle.test.ts` lists every package the bundle
    requires as it runs (its `createRequire` calls, which the metafile does
    not show, and its `__require`s) and fails on any it does not name.
  - **Refused:** `@consola/harness-cursor` (`refuseCursor`): an import of it
    fails the build, naming what imported it, and so does any `@cursor/sdk`
    left in what it writes ("No harness the host does not register is in its
    graph"). Nothing reaches it today; should something again, it is cut where
    it starts, never stubbed.
  - **Bundled: the Claude Agent SDK's JavaScript**, through
    `@consola/harness-claude`, which depends on it. It goes in at the version
    and with the peers the lockfile resolves (0.3.321, `@anthropic-ai/sdk`
    0.93.0), with no native CLI of its own (the workspace's overrides drop
    those, the host always passes `pathToClaudeCodeExecutable`, and
    `session/bundle.test.ts` finds none of `@anthropic-ai/claude-agent-sdk-<platform>`
    among the bundle's inputs), where an install in the
    template would resolve its peers again and fetch a native CLI nothing runs.
    So the bundle, like the template, is never published or released
    ("Licensing"); `session/bundle.test.ts` asserts the SDK is in it, so undoing this is
    a decision, not an accident.
  - A banner gives the CommonJS modules in it `require`, `__filename` and
    `__dirname` for the bundle's own file, and names are kept (`keepNames`).
- **The template**, `sandbox-template/`: a `Dockerfile` in the format
  `@consola/sandbox/e2b` builds (one stage; `packages/sandbox/AGENTS.md`,
  "Templates") holding Node 26.13.1, git, `gh`, the Claude Code and Codex CLIs at
  pinned versions (`gh` in `/usr/local/lib/gh/`, behind a wrapper at
  `/usr/local/bin/gh`), the session host's bundle (`dist/session/`'s two files) in
  `/opt/consola`, and
  `consola-session-start`, `-finish` and `-follow`. No version goes in an `ARG`, which E2B keeps as a
  variable of every command the sandbox runs, and it writes no t3 settings: a
  `launchArgs` there would override the host's approval mode ("The host never
  moves a thread's access mode"). `pnpm --filter @consola/host template:build`
  (`scripts/build-template.ts`) bundles, stages the folder with the session
  host's two files and the fff-node patch in `dist/sandbox-template/`, and builds it on
  E2B with `buildE2BTemplate` under `SESSION_TEMPLATE` (or the name
  `CONSOLA_SESSION_TEMPLATE` gives), with `E2B_API_KEY` from
  the environment or `packages/sandbox/.env`.
- **The start script**, `consola-session-start` (POSIX `sh`), run by the runner
  in each sandbox: with no `CONSOLA_REPOSITORY` (unset or empty) it clones
  nothing and makes `/workspace/repo` empty, and refuses a
  `CONSOLA_CHECKOUT_REF` (on stderr, exit 1); otherwise it clones `https://github.com/$CONSOLA_REPOSITORY.git` into
  `/workspace/repo` (the whole URL, so an owner starting with `-` is no option)
  with a credential helper for github.com that answers with the first line,
  trimmed, of the file `$CONSOLA_GIT_TOKEN_FILE` names when it is readable and
  not empty (read afresh at every call: the runner writes the session's token
  to `/workspace/.consola/git-token` before the script runs and replaces it
  before its hour runs out, which a running process's environment could not
  show; a template built before reads none), else with `$GIT_TOKEN` as the
  environment holds it, else with nothing, so the token is never in a URL, on a
  command line, in `.git/config` or in git's error text; the repository keeps that helper (an
  empty one first, so no helper of the machine's is asked or stores the token),
  `user.name` `Consola session` and `user.email` `session@consola.invalid`. A
  failed clone prints one `clone-failed` line (`StartScriptLine`), git's words
  with the token (the file's and `$GIT_TOKEN`, each as it is and URL-encoded)
  taken out by `node -e`, and exits 1.
  With `CONSOLA_CHECKOUT_REF` (an agent run's) it then fetches that ref, checks
  `CONSOLA_CHECKOUT_SHA` out detached and requires `HEAD` to be it, a failure
  printing the same one line. It makes `/workspace/.consola` `0700`, every
  time (the runner may have made it already, at `0755`, for `agent-run.json`,
  and the host refuses a socket folder others may open), writes
  `$CONSOLA_PASS_PUBLIC_KEY` to `/workspace/.consola/pass-public-key.pem`,
  signs Codex in for a Codex session (`codex login --with-api-key`, the key on
  stdin: Codex reads no API key from its environment, where Claude Code reads
  `ANTHROPIC_API_KEY`), and then `exec`s `node /opt/consola/consola-host.mjs
  session … --cwd /workspace/repo --bind 0.0.0.0 --port 7420 --pass-public-key
  … --idle-minutes ${CONSOLA_SESSION_IDLE_MINUTES:-10} --follow-socket
  /workspace/.consola/host.sock`, with `--agent-run
  "$CONSOLA_AGENT_RUN"` added for an agent run (the file must be there), having
  written its pid (`exec` keeps it, so it is the host's) to
  `/workspace/.consola/host.pid`. Bound past loopback,
  the host's descriptor names no platform or version ("Before the socket").
  Stdout is the runner's: nothing else is printed there.
- **The finish script**, `consola-session-finish` (POSIX `sh`, beside the start
  script), which the runner runs before it stops a ready session's sandbox
  (`SESSION_FINISH_ARGV`): it sends that pid SIGTERM, so the host prints its
  record's `record-done` as it stops ("The record"), and exits 0; with no pid
  file, or a pid that is no positive whole number (`0` would signal its own
  process group) or no process, it signals nothing and exits 1. A template built before it has no such script, and its stops seal
  `unfinished`. `scripts/build-template.ts` stages it with the start script.
- **The follow script**, `consola-session-follow` (POSIX `sh`): `exec node
  /opt/consola/consola-host.mjs follow --socket
  "${CONSOLA_WORKSPACE:-/workspace}/.consola/host.sock"`, which a runner that
  takes a session over runs ("Following the session again"). Stdout is the
  runner's. A template built before it has none (exit 127), cannot be taken
  over, and its sessions are sealed instead.
- **The `gh` wrapper**, `/usr/local/bin/gh` (POSIX `sh`), over the real `gh` in
  `/usr/local/lib/gh/gh`, which it runs by that absolute path, never itself.
  With `GH_TOKEN` unset or empty and `$CONSOLA_GH_TOKEN_FILE` a readable file,
  it exports `GH_TOKEN` from the file's first line, trimmed, for that call
  alone; the token is never an argument, and the variable it reads it into is
  unset before the real `gh` runs. Only an agent run's sandbox gets that
  variable, and a runner gives it instead of `GH_TOKEN`, never both: a set
  `GH_TOKEN` wins, and goes stale after its hour.
- **Tests** (`src/session/bundle.test.ts`) build the bundle, read its metafile (only
  Node's modules imported, no module of Cursor's harness's Node side or its SDK,
  Claude's SDK in,
  none of the runner's code, the sandbox interface or E2B's SDK, and of the
  host's own code the core and the session program alone, from its entry),
  and run it from a temporary folder holding the two files and the run-time
  packages (the workspace's own), with `NODE_PATH` taken out of its
  environment: pnpm sets it for the test runner, and with it a bundle finds
  packages in the workspace's store that no sandbox has. There a claude and a
  codex session each run to `ready` and `dev-pass` against fake CLIs and exit
  0 on SIGTERM, it fails to start without the run-time packages, and its
  history worker reads a Claude conversation. They list what the bundle
  requires as it runs (above), check the Dockerfile's instructions, versions
  and patch against the workspace's (Node unpacked whole, once the base
  image's own Node is gone; Claude Code's postinstall allowed; and a Claude Code
  no older than the one the bundled SDK names, `sandbox-template/README.md`), and
  run the start script under `sh` with stand-ins for `git`, `node` and
  `codex`, with a repository and without one (no git run, the folder empty).
  Every line the bundle or the script prints is read as the runner reads it,
  with the protocol's `readSessionLine`, and a token the script takes out must
  read as the protocol's `REDACTED`.

## The machine host

The machine host runs the person's conversations on their own Mac, many sessions in one process,
for the desktop (42.19, CON-187). Desktop main starts it with Electron's Node, from the person's
login environment, and is its one client (42.37, CON-205, `apps/desktop/src/main/machineHost/`);
it ends when Consola quits (outliving the app is CON-6). It is the core with four settings of its
own:

| | session host | machine host |
| --- | --- | --- |
| Who may connect | a pass, then a ticket, on a port; a session's CLI to `/mcp` with its token | desktop main, over a Unix socket only the person's user can open; a session's CLI to `/mcp` on a loopback port, with its token |
| Sessions per process | one | many, on one composition |
| Where the record lives | t3's in-memory SQLite | t3's SQLite file in the state folder, kept |
| What goes out | the lines on stdout the runner reads | nothing: one ready line for main |

```
consola-machine-host --state-dir <dir> [--socket <path, default <dir>/socket/host.sock>] [--worktrees-dir <dir>] [--end-with-stdin]
```

- **It ends with its parent.** SIGTERM or SIGINT closes every session, then the composition, and
  the process exits 0. With `--end-with-stdin` it does the same once its stdin ends: desktop main
  starts it with a pipe it never writes, which closes as main's process ends however it ends, so a
  Consola that crashed leaves no host holding the state folder's lock.
- **It forgets how it was started.** Desktop main runs it on Electron's own Node with
  `ELECTRON_RUN_AS_NODE=1`. `runMachineProcess` takes that out of the process's environment
  before anything runs (`forgetLaunchVariables`, `LAUNCH_ONLY_VARIABLES`): Codex hands its
  environment on whole, so `codex app-server` and every command its agent ran would get it, and an
  Electron app among them (`electron .`, an editor) would run as plain Node and exit. A harness
  that needs it for a child sets it itself, as Claude's history worker does.

- **The rings.** `machine/core/` is pure: a harness record and the instances it becomes
  (`harnessRecord.ts`), main's requests (`requests.ts`), the folder-trust rule
  (`folderTrust.ts`) and which saved app document a session may hand main
  (`appDocuments.ts`). `machine/runtime/machineSessions.ts` holds the sessions,
  `machine/runtime/appDocuments.ts` checks an app document's id against its thread,
  `machine/runtime/folderTrust.ts` reads what each CLI's record says of a folder,
  `machine/adapters/machineServer.ts` the server and
  `machine/adapters/stateFolder.ts` the state folder, `machine/bin.ts` the
  wiring and the process, and `machine/main.ts` the bin, which listens for SIGTERM and SIGINT
  before it loads anything, as `session/main.ts` does.
- **The socket.** `listenMachineHost` is the core's `listenHost` on `{ socketPath }`
  (`adapters/socketPath.ts`): a folder the host makes is made `0700`, and one that is there must be
  the user's own and private (`decidePrivateFolder`: one others may open refuses the start and is
  left as it was, never made private); the socket is made `0600` once bound, and nothing at the
  path that is not the host's own is replaced: a symbolic link, a file, a folder, another user's
  socket, or a socket a host still answers on refuses the start; a socket a host that died left is
  taken over. A path longer than a Unix socket's address holds (103 bytes) is refused, so main
  chooses a short one: the default under `~/Library/Application Support/Consola/` is about 95 of
  those bytes for a short user name, and a longer name or folder passes the limit (a folder of its
  own under the system's temporary folder, or `~/.consola/`, is shorter). Closing the scope removes
  the socket.
  Every frame a client sends is held to `SOCKET_FRAME_MAX_BYTES` (`incomingFrameMaxBytes`, `ws`'s
  `maxPayload`, which closes the socket with `1009`), the cap main's relay keeps. Once it listens,
  stdout gets one line, `{"type":"ready","socket":"<path>"}`, and nothing else; every log goes to
  stderr.
- **Main's calls** (`MACHINE_SESSIONS_PATH`, the access's own routes, no credential: only the
  person's user reaches the socket): `GET /machine/sessions` lists the open sessions
  (`{ sessions: [{ sessionId, harnessId, instanceId, cwd }] }`, `instanceId` the record's
  instance the session runs on, `harness-<id>` or `nofolder-<id>`, the only one its commands may
  name); `POST /machine/sessions` with
  `{ sessionId, cwd, harness, model?, folderAnswer?, runtimeMode? }` opens one (`201` and the session, `400`
  with the reader's reason, `409` for a harness it does not run, a session open, or recorded, on
  another harness or folder, or a folder that waits for the person's answer, with the question
  (below, "Folder trust"), `413` past `MACHINE_REQUEST_MAX_BYTES`, which holds while the body is
  read, a chunked one included); `DELETE /machine/sessions/<id>` closes one (`204`, or `404` when
  none is open); `GET /machine/sessions/<id>/app-documents/<attachment id>` (42.43, CON-211)
  answers an MCP app's document the orchestration saved for that open session's thread
  (`ThreadHandle.appDocument`), as `@consola/conversation/mcpApp`'s `mcpAppDocumentResponse`
  answers it (the frame's bootstraps, its sandbox and the policy the tool declared), for desktop
  main to serve on its own scheme. Every session shares the composition's attachments folder, so
  the id alone finds nothing: a tool row of that session's thread must name it
  (`machine/core/appDocuments.ts`, `savedAppOf`, `mcpAppFromToolItem` as the session host's record
  finds one), whose app gives the policy. A row alone is not enough, since a tool's output is the
  tool's to write (Codex's MCP tools are not checked for a forged app, as Claude's are), so the id
  must also be a document the orchestration saved for that thread
  (`machine/runtime/appDocuments.ts`, `threadAppOf`: its thread part the thread's,
  `parseThreadSegmentFromAttachmentId`, as `threadHtmlRenderAttachmentIds` checks one, and its kind
  `McpAppSnapshot`'s `-html`), never another thread's, an image or an upload; anything else (a
  session not open, such an id, a document no row names, one not saved or not UTF-8) is a `404`,
  and any method but `GET` a `405`; and `GET /machine/worktrees`
  (`MACHINE_WORKTREES_PATH`, for a host started with `--worktrees-dir`, a `404`
  otherwise) answers every thread's worktree in the record, archived ones
  included, with its parent thread, and the folders a preparation or a handoff
  has claimed but not yet bound or removed (`{ worktrees: [{ threadId,
  parentThreadId, worktreePath }], preparing: [path] }`), which main reads
  before it takes a folder under its worktrees folder for an orphan. A refusal's
  body is `@consola/runner-protocol`'s `MachineRefusal` (`{ error, question? }`). Opening an open
  session again on the same harness and folder answers it as it is, where the folder-trust rule
  lets it go on.
- **Reaching the socket is running any binary as the person.** An open names its harness record
  whole, `binaryPath` included, and the host runs that binary with the person's user, environment
  and login. The socket is the person's alone, so this is no wider than their own shell, but it
  makes main the one that decides what runs: main builds every open from its own records (the
  harness record, the session's folder), never from fields the renderer sends (CON-205).
- **A socket per session.** `GET /ws?session=<id>`, with t3's protocol parameter (and
  `frameParts=1`, as main opens it), is served that open session's thread as the session host
  serves its one (`SocketAdmission.session`), with no credential's end (`until: null`) but its
  session's (`sessionEnd`, the handle's `closed`): once the session closes (main's `DELETE`, or its
  thread's event stream ending) every socket on it is closed with `4401` (`Session <id> was
  closed.`), and its thread refuses every command (`SessionClosed`), so a socket opened before
  the close can start no turn. A socket naming no open session is refused with `4401`. None of t3's calls before the socket is served
  (`httpSession: null`): each is the `404` of an unknown path. Its environment names the machine
  (`hostEnvironment`, `namesMachine: true`), its id the session's.
- **Harness records become instances.** A record is the desktop's `Harness` launch fields
  (`HarnessRecord`: `id`, `driverId`, `binaryPath?`, `configDir?`, `extraArgs`; root `AGENTS.md`,
  "Harnesses Are Launch Descriptions"), handed in with each open. `harnessInstanceOf` makes it
  t3's provider instance `harness-<id>` (never a default instance's id, which is a driver kind)
  on its CLI's driver (`claude` → `claudeAgent`, `codex` → `codex`; Antigravity's, whose harness
  the host does not register, is refused in words), with `binaryPath`, `homePath` (the config
  folder: `CLAUDE_CONFIG_DIR` or `CODEX_HOME`) and `launchArgs` (the extra arguments as t3's
  launch-argument text, each kept whole, `launchArgsOf`); for sessions that load nothing from
  their folder (below, "Folder trust"), the instance `nofolder-<id>`, the same with its harness's
  `withoutFolder` added (Claude's `settingSources: ["user"]`). Every Claude instance, either kind,
  also carries `disallowedTools: ["EnterWorktree", "ExitWorktree"]` (`CLAUDE_DISALLOWED_TOOLS`,
  the harness's `everyInstance`): Claude Code's own worktree tools move its process into a folder
  nothing follows, so a conversation moves to a worktree only through the host's handoff ("A
  conversation's own worktree"). A replay never sees it: the replay kit's adapter runs on its own
  default settings. A record that pins nothing leaves them
  empty, which t3 resolves as the ambient environment does (the CLI on the `PATH`, the inherited
  config folder). The open writes the instance into t3's settings (`providerInstances`) when it is
  not there as it is, and waits for t3's provider list to name it: the composition hydrates every
  instance the settings name of a harness the host registers, and none by default
  (`CompositionInstances` `fromSettings`), and composes t3's settings watcher, held to the same
  `includes`, so an instance written later is hydrated then. A session's model is the one asked
  for on its instance, else its driver's default (`modelSelectionOn`).
- **Many sessions, one composition.** `makeMachineSessions` builds and starts the composition
  (`layerComposition(machineComposition(stateDir))`, the core's `buildComposition`) in the
  process's scope, and opens each session on it (`openSessionIn`) in a scope of the session's own,
  a new thread in the mode main asked for (`openingRuntimeMode`, "The host never moves a thread's
  access mode"), and offers its sockets `MACHINE_HOST_COMMANDS`. A new thread goes in its folder's project: t3 keeps one project per
  folder, so a second session in a folder joins the project the first filed. t3 would title every
  thread of a project on one model, so the second session's first message would go to the first
  one's instance (another account, maybe another vendor); each thread titles on its own instance
  instead (the orchestration's `ThreadTitleModel`, "Titles" above), and one its instance cannot
  title is asked of no other instance. An open writes no title model into t3's settings
  (`OpenPolicy.textModel` `none`): the composition's is no one session's. A session whose
  thread's event stream ends is closed. Closing a session closes its handle first (`closed`: no command is taken, a dispatch
  under way is waited for, its sockets close), then lets its provider sessions go, and its side
  chats' (CON-262; so a no to the folder question closes them with their session), (t3's `detach`,
  which ends a CLI no other thread uses), read from the record; its thread stays in the record,
  and so do its side chats, which a reopen serves again.
  Stopping the process closes every session, then the composition.
- **The record on disk.** t3's SQLite file, `<state-dir>/userdata/statev2.sqlite` (the
  orchestration's `SqlitePersistence.layerConfig`, migrated as t3's server opens it), beside t3's
  settings, `<state-dir>/userdata/settings.json`, which keeps the instances. After a restart
  nothing is open until main opens it again; opening a session whose thread the record holds
  follows that thread as it is, its conversation there, but only on the harness instance and in
  the folder's project the record holds it on (another is a `409`, as for an open session). A
  message sent then goes on in the same thread, and t3 resumes the CLI's own conversation from the
  record (Claude's `resume`), as its server does after a restart.
- **The state folder** (`machine/adapters/stateFolder.ts`, before t3 opens anything in it): made
  `0700` when it is not there, and one that is there must be the user's own and private, as the
  socket's folder; t3's `userdata/` is made `0700`, and the record and the settings `0600` (SQLite
  makes the record's `-wal` and `-shm` with the record's mode, and t3's settings writes keep the
  file's). A fresh settings file is `{"enableProviderUpdateChecks":false}`: the host asks no one
  online for a CLI's latest version or t3's model manifest, since the person's CLIs are theirs to
  update. The folder is locked for the process (`machine-host.lock`, an exclusive SQLite
  transaction, let go when the process ends however it ends), so a second host on the same folder,
  on any socket, refuses to start (`Another machine host has the state folder <dir> open.`)
  rather than open the same record.
- **What it runs on the Mac.** Each session's CLI is its record's binary with its record's config
  folder, as the person, and Claude's through the Agent SDK with `pathToClaudeCodeExecutable`,
  always set (Claude's `makeClaudeQueryOptions`: the record's binary, else the person's own
  `claude` on the `PATH`), so the SDK never looks for a Claude Code of its own. A Mac with no
  `claude` there says so in the turn's error, in words (Claude's `ClaudeCodeNotFoundError`): Claude
  Code is not installed on the `PATH`, or at the record's binary path, and to install it or set the
  harness's binary path, rather than that a CLI exited.
  The composition composes Codex's installation service built on its first use
  (`CodexInstallation.layerLazy`, CON-236): t3's runs `codex --version` from the `PATH` as it is
  built, and the host's Codex, never a managed one, asks only for its compatibility policy, which
  runs nothing. So the machine host runs no `codex` until a Codex harness is opened, and then only
  that record's binary, with its config folder. Everything in "What `open` does" and "What a turn
  does on the person's machine" holds for each session.
- **Folder trust** (42.35, CON-203, kept since CON-234). A session loads its folder's own
  settings, hooks and MCP servers only where its harness's CLI already trusts the folder (the
  person answered the CLI's own prompt, in a terminal). Elsewhere it waits for the person: main
  asks, keeps the answer per folder, never in the CLI's own trust file, and sends it with every
  open in that folder (`folderAnswer`, `yes` or `no`: `@consola/runner-protocol`'s
  `FolderAnswer`). One rule for every harness (`machine/core/folderTrust.ts`, `decideFolder`):
  - **The CLI trusts the folder, or the answer is yes:** the session opens on `harness-<id>` and
    loads what its CLI loads of the folder. The CLI's trust comes first, a no given before it
    notwithstanding.
  - **No:** it opens on `nofolder-<id>`, which loads nothing from the folder.
  - **No answer, and the CLI does not trust it:** the open is refused `409` with the question
    (`MachineRefusal`'s `question`, a `FolderQuestion`: the folder's real path, which main keeps
    the answer by, the harness record, and what the CLI would load as the folder's own, `loads`:
    the folder's files, a worktree's main checkout's local settings, and the memory and skills of
    the folders above it, `readClaudeFolderFiles`), and nothing opens until main opens it again
    with the person's answer.
  - **A conversation goes on as it began** (`decideHeldFolder`): one open, or recorded, on
    `nofolder-<id>` goes on there whatever is answered now (it needs no answer); one on
    `harness-<id>` goes on only where the rule still loads the folder, and is refused, in words,
    once the answer is no (a thread keeps its instance: a new session takes the no). The host
    judges an answer only as a session opens: a session open on `harness-<id>` when the person
    changes their answer to no goes on as it is, its CLI with the folder's settings loaded, so main
    (CON-205) closes every open session in that folder when it records the no.

  Each harness says how it keeps a folder out (`MACHINE_HARNESSES`' `folderGate`), and what its
  CLI's record says is read in `machine/runtime/folderTrust.ts`:
  - **Claude** (`host`). Through the Agent SDK, Claude Code asks no trust question and loads the
    folder's sources whatever its record says: seen with Claude Code 2.1.332 and the SDK 0.3.321
    against a throwaway config folder, with `settingSources` left out (t3's turn until now) or all
    three, the folder's project and local `SessionStart` hooks ran at start, its
    `UserPromptSubmit` and `Stop` hooks on a turn, its `.mcp.json` server started (with no
    `enableAllProjectMcpServers` anywhere), and its commands, agents and skills reached the turn's
    prompt, with `hasTrustDialogAccepted` true or false; with `["user"]` none of them did, and the
    user's own hooks still ran. So the host keeps the folder out: `nofolder-<id>` carries
    `settingSources: ["user"]`, which harness-claude's adapter hands the SDK for every turn
    (dropping a `--setting-sources` launch argument), title generation (`--setting-sources user`)
    and its own reads of settings. A record whose extra arguments name a file or folder Claude
    Code reads or writes by a path inside the session's folder is refused there, in words
    (`argumentsIntoFolder`, over harness-claude's `claudeLaunchArgPathsInFolder`, which parses
    them as the adapter does: `--settings`, `--agents`, whose agents can define MCP servers,
    `--mcp-config`, `--system-prompt-file`, `--append-system-prompt-file`, `--debug-file`,
    `--add-dir` and `--plugin-dir`). It fails closed: only an absolute path, a `~/` one where the
    adapter reads the file itself, or, for a flag that takes one, a JSON object every reader reads
    as JSON is kept; a relative path, an array, JSON that does not parse, and a bare or empty
    value are refused. On `harness-<id>` the arguments are kept as they are. The folder's `CLAUDE.md` did not reach a turn in that check
    either way, even through `claude -p`, so its loading is the SDK's documented rule (`project`
    loads it). Its trust is `readClaudeFolderTrust` (harness-claude): the record's
    `projects[<folder>].hasTrustDialogAccepted` in the config folder's `.claude.json` (else
    `~/.claude.json`), for the folder's real path or a folder above it up to the first with a
    `.git`, as Claude Code walks it; anything else, a worktree trusted through its main checkout
    included, reads as untrusted and costs a question, never a folder loaded unasked.
  - **Codex** (`cli`). Codex keeps an untrusted folder out itself: with codex-cli 0.172.0,
    `codex app-server`'s `config/read` disables a folder's `.codex` layer (its config, MCP
    servers, hooks and exec policies; its skills still load) until Codex's own record trusts the
    folder (`[projects."<path>"] trust_level = "trusted"`). So a Codex open needs no answer and
    asks nothing: it always opens on `harness-<id>`, and a yes cannot load an untrusted folder's
    layer either (Consola writes no Codex trust). That gate is counted on only from the version it
    was seen in (`MACHINE_HARNESSES`' `cliGateSince`, `0.172.0`; `decideCliGate`): where Codex's
    record does not trust the folder (`readCodexFolderTrust`, harness-codex: the folder's real path
    or its repository's, in `<CODEX_HOME>/config.toml`, else "untrusted"), the host asks the
    record's binary its version (`codex --version`, from the home folder, with the record's
    config folder; kept per binary path until the binary's modification time or size changes, and
    not asked again for a session already open) and refuses, in words, a Codex older than that,
    or one whose version it cannot read, rather than run on a gate it may not have. Whether Codex should be asked too, as Claude
    is, is the owner's call.

  A session with a tool policy never reaches the machine host: those stay terminal sessions,
  launched `--restricted` (root `AGENTS.md`, "Never Type Into a Confirmation Menu").
- **A conversation's own worktree** (`runtime/worktrees.ts`, `core/worktrees.ts`). Started with
  `--worktrees-dir <dir>` (desktop main's managed worktrees folder, `~/.consola/worktrees`), the
  host makes a conversation's worktree there, always a direct child of it; without the flag it
  offers none of what follows: no tools, no capability, and a message that asks for one refused.
  The thread's `worktreePath` and `branch` are the one record of where it works: main follows
  them through its conversation follower; the project, and the folder answer, stay keyed on the
  session's folder.
  - **A first message may ask for one** (`defer_start` with `ConversationWorkspaceStart`: a new
    worktree from a base, fetched from its remote first or not, or an existing worktree). The
    handle lets it through only where `decideWorkspaceStart` says: the session's own thread, its
    first message, no worktree yet, the session's folder a repository's top folder and not a
    worktree itself, read with git, a base that is a plain name (`isSafeBaseRef`: no leading
    dash, space or revision syntax); an existing worktree must be one of the same repository
    (`--git-common-dir`), its own top folder, directly under the worktrees folder, by real paths.
    Every other message to the session's thread waits while one is decided, so none lands
    between the check and the dispatch.
  - **The watcher** (`WorktreeHost.watch`, one per session, in its scope, over `snapshots()`)
    prepares each run that turns `preparing`, once each time it does; a run found `preparing` with no preparation
    under way (after a restart) is let go where its worktree is bound and still there, else
    prepared again.
  - **A preparation** (t3's `prepareInBackground`, cut down: no task folders, setup scripts or
    t3 settings): a temporary branch, `consola/<8 hex>`; its name generated from the first message
    in parallel (the router's `generateBranchName` with `instanceOnly`, from the project's root,
    `BRANCH_NAME_TIMEOUT`, 20 s, under `consola/` whatever the settings' `branchNamePrefix` says);
    `prepared-run.progress`; the base fetched where asked and a remote has it (a base with no
    counterpart there starts from the local one; a remote that cannot be reached, from its branch
    as last fetched, else the local base, the card's fetch stage a warning); the folder claimed
    (`<repository>-<8 hex>`, `-2`, `-3`… on a collision) before git makes it; `createWorktree`
    with that explicit path, never `path: null` (whose default is t3's nested layout), and no
    submodule checked out (`submodules: 'none'`, so the card shows no submodule stage: fetch,
    checkout, agent): main keeps a tree with a nested repository and never forces the removal git
    refuses for a submodule, so one checked out would keep the tree for good, and a freshly
    fetched `.gitmodules` chooses nothing to clone; an agent that needs them runs
    `git submodule update --init` itself, and main then keeps that tree, as any with a nested
    repository; the thread bound (`thread.metadata.update`, compare-and-set on no
    worktree, uninterruptible); the branch renamed while it is still the temporary one, the name
    git took remembered as it renames (`renameTemporaryBranch`), then recorded by a second
    compare-and-set on both, whose failure fails the preparation; then `prepared-run.release`, the
    claim let go. Every git command runs
    with the repository's hooks off (`RepositoryHooks` `none`), so no hook of a freshly fetched
    branch runs. Whatever fails or is cancelled before the release takes back what this
    preparation made (its worktree with `force`, since no agent ran in it, and its branch, deleted
    even where the worktree could not be removed: `takeBackWorktree`) and
    the binding, lets the claim go, then fails the run in words, or releases it in place where the
    person chose the current checkout, or leaves it `preparing` where the session closed (the
    next open prepares it again).
  - **A Stop** of a run that waits on its worktree (`run.interrupt`) never reaches the
    orchestration: the handle hands it to the policy (`OpenWorktrees.stop`), which stops the
    preparation, takes back what it made and fails the run in words. Interrupted, a run that never
    started would hold every later message for a worktree, and `prepared-run.retry` takes a failed
    run alone. A message sent after a failed setup waits for the card's Retry or the current
    checkout, as the orchestration holds it. The run's failure is a validation error, not
    retryable, which conversation-ui's failure row offers no Resend for: the card is the way on.
  - **The setup card** (`worktrees.subscribeSetup`, the orchestration's `WorktreeSetupTracker`;
    `worktrees.setupAction`): `cancel` interrupts the preparation (the tracker refuses once the run
    is being let go); `retry` is `prepared-run.retry` on the failed run, which the watcher then
    prepares again; `current-checkout` cancels and releases in place while it prepares, or after a
    failure retries and releases in place.
  - **The agent's tools** (below, "Consola's MCP server and its apps") hand off, read and list.
  - **What it never does.** It never writes or reads the orchestration's own worktrees folder
    setting (`worktreesDirectory`), and never restores a worktree that went missing: the
    orchestration's `restoreMissingWorktree` restores only under its own worktrees folder
    (`<state>/worktrees`), which nothing is made in, and only main rebuilds a folder a session
    names, at its recorded commit. A turn in a worktree loads its project's configuration from
    the root (`projectRoot`, Claude's `projectConfigRoot`: `packages/harness-claude/AGENTS.md`),
    never from the worktree's branch: seen with Claude Code 2.1.336, and a Claude Code that does
    not know the option refuses it and fails the turn rather than ignoring it (read from 2.1.336's
    parser). Codex's thread starts with the worktree and its repository untrusted, so it loads no
    project config layer there (`packages/harness-codex/AGENTS.md`, "A thread in a worktree").
    A title is generated from the root too (`packages/orchestration/AGENTS.md`).
  - **Main's view**: `GET /machine/worktrees` ("Main's calls", above).
- **Settings of harnesses it does not register.** The settings file is the machine host's own, in
  its state folder, and only it writes instances there, from records of the drivers it runs: no
  instance of a harness it does not register is ever in it, so `HOST_SETTINGS_FORMS` (all five
  registered harnesses) names every secret field it can hold. An unregistered harness's key in
  that file would be neither moved to the secret store nor redacted (`packages/orchestration/AGENTS.md`).
- **The bundle.** `pnpm --filter @consola/host bundle:machine` (`scripts/bundle-machine.ts`)
  writes `dist/machine/consola-machine-host.mjs` from `src/machine/main.ts`, Claude's
  `claude-history-worker.mjs` beside it, and its metafile. It holds neither the session program
  (`src/session/`) nor the runner or the sandboxes, refuses Cursor's harness, and
  keeps the Claude Agent SDK external: the desktop installer hands it to people, so it carries the
  SDK's JavaScript beside the bundle as an ordinary production dependency (42.34, CON-202), never
  inside it, and never the SDK's own Claude Code executables (the workspace's overrides never
  install them). `@ff-labs/fff-node` and `ffi-rs` are external too, as in the session host's
  bundle, and so must sit beside it. What is external is `MACHINE_RUN_TIME_PACKAGES`
  (`scripts/stage-machine.ts`).
- **The stage**, as the installer carries it: `node scripts/stage-machine.ts --out <dir>
  [--platform darwin] [--arch arm64|x64]` (this machine's by default) writes the bundle's two files
  (no metafile), and in `node_modules/`, as real files in a flat layout, each run-time package with
  what it loads, at the version the workspace package that depends on it resolves (the lockfile's,
  with pnpm's patches applied, fff-node's included): its `dependencies`, and the
  `optionalDependencies` whose `os`, `cpu` and `libc` fit the target (each native build). It takes
  them from the workspace's own install and downloads nothing: an optional package the target needs
  that the install lacks (another architecture's native build, which the lockfile names with its
  platform) stops it, naming the install that adds it (`pnpm install --frozen-lockfile
  --cpu=arm64,x64`). It fails closed: an optional package neither installed nor in the lockfile
  stops it as well, unless the lockfile's `overrides:` drop it with `'-'` (`droppedByOverride`, as
  the workspace drops the SDK's own executables; a selector with a version range counts as no
  drop). `planMachineStage` says what a stage carries without writing it, which the desktop's
  `afterPack` requires in the packed app. A package's peers are not carried: none of them loads one (the SDK's `sdk.mjs`
  holds its own), and `machineBundle.test.ts` runs a Claude turn from a stage. It refuses any
  `@anthropic-ai/claude-agent-sdk-<platform>`, and a folder that holds anything but an earlier
  stage. `package.json` names the run-time packages as its dependencies. The desktop's packaging
  runs it once per architecture it packs (`apps/desktop/scripts/machine-host-pack.mjs`, root
  `AGENTS.md`, "Build Outputs"), and the app carries the stage in
  `Contents/Resources/machine-host/`, where Electron's own Node (`ELECTRON_RUN_AS_NODE`, Node 24
  in Electron 43) starts it.
- **Tests.** `adapters/socketPath.test.ts` (the socket's modes, a socket admitted with no end, the
  paths it refuses, a dead host's socket taken over), `core/socketPath.test.ts`,
  `machine/core/harnessRecord.test.ts` (the two instances, the open request's `folderAnswer`),
  `machine/core/folderTrust.test.ts` (the rule's table), and
  `machine/adapters/machineServer.test.ts`, the machine
  host end to end: started with node over a replay of t3's `simple` fixture
  (`testing/replayMachine.ts`, each instance replaying its own copy,
  `replayClaudeDriverPerInstance`), two sessions on two harness instances with binaries and
  config folders of their own, a message to each over its socket (`testing/hostClient.ts`
  `connectMachineSession`, `ws`'s `ws+unix:` URL), each session titled on its own instance, which
  was asked once (each instance names itself and counts its asks in its titles, `replayTitleOn`),
  a restart
  on the production composition (`replayMachine.ts none`), both conversations read back, a close,
  and each record's binary seen running with its own config folder alone, and nothing from the
  `PATH`; a Codex harness on the production composition, no `codex` run before it is opened and
  only the record's own after, its version probe and the `app-server` its turn starts; a session
  resumed after a restart (t3's `multi_turn_restart`, one part of the recording per host process,
  `replayMachine.ts multi_turn_restart:1` then `:2`, the second `query.open` resuming the CLI's
  conversation) whose second turn runs, a reopen on another harness or folder refused, and a
  socket open on it closed with `4401` as it closes; the folder-trust rule (a no's session on
  `nofolder-<id>`, as its open answers, whose settings name `settingSources: ["user"]`; a message
  and a model naming `harness-<id>`, registered by a yes session of the same record in the same
  folder, refused from the no's own socket, and the no's turn then run on `nofolder-<id>`; a yes, a
  restart and no answer leaving it there; an untrusted folder with no answer refused with the
  question, its `loads` named; the same open once the record's `.claude.json` trusts the folder,
  on `harness-<id>` with no answer; a yes session refused once the answer is no; a no's record
  with `--agents team.json` refused, and with an absolute path opened); Codex's gate floor (a
  fake Codex 0.171.0 refused in a folder its `config.toml` does not trust, its version asked of
  the record's binary once for two opens, then opened once the record trusts the folder, and a
  changed binary, 0.172.10, asked again and opened in an untrusted one); an MCP app's saved
  document (the MCP app replay) served to its own session exactly as `mcpAppDocumentResponse`
  answers it, with its tool's policy, and a `404` for another session's thread, an id no row
  names and a closed session (`machine/runtime/appDocuments.test.ts`: a row naming another
  thread's document, an upload or an image of its own, refused); the state
  folder's modes, its fresh settings and its lock; a session's side chats (CON-262: one started on
  its own socket, on its `nofolder-<id>` instance, listed and read there, and none listed, read,
  written, started or deleted from another session's socket; served again after a restart, and
  never opened as a session of its own); and the refusals (a harness it does not run, a bad body,
  a chunked one past the cap). `runtime/threadRuntime.test.ts` holds the side chats' rules (a
  start listed and served, a message to it alone, a used one kept; every other fork refused; an
  unused one deleted and nothing else; none in a session a program added threads to) and
  `core/commandPolicy.test.ts` the decisions. A session's subagents' threads, of the paced
  `subagent` replay: one seen working then done and read on its own session's socket, refused on
  another's, never opened as a session, and read again after a restart.
  `runtime/subagentThreads.test.ts` holds their rules over Claude's and Codex's recordings (each
  depth read, each command refused, a deleted one and one below it gone, a Codex subagent's
  approval asked and answered on the session's thread) and over made-up records (another session's,
  a fork's, a loop, one too deep), and `adapters/rpcServer.test.ts` the socket (one followed as it
  works, its items and an image it opened read, a relative path's not, uploads and app requests
  refused). A conversation's own worktree: the machine host
  started with `--worktrees-dir` makes the first message's worktree (the session's config says
  `worktrees`, the folder directly under the worktrees folder on `consola/replay-branch`, and
  `GET /machine/worktrees` names it with nothing claimed left), and serves its setup to its own
  session's socket alone (another session's is refused both methods), while one started without it
  answers that route `404`; `runtime/worktrees.test.ts`, on t3's orchestration over replays in
  real repositories: the first message's worktree (bound before its run starts, renamed, the card
  heard to its end, nothing in the orchestration's own worktrees folder and its setting never
  written, an existing worktree outside the folder or of another repository and a branch it names
  refused), a cancel that takes the worktree and branch back and fails the run then a retry, the
  current checkout chosen mid-way, a Stop mid-way, a run found preparing as the watcher starts, an
  existing worktree, a base fetched from a local bare origin, and a handoff whose continuation runs
  the next turn in the worktree (`multi_turn_restart`, its second prompt offered as the agent's),
  `consola_show_changes` reading the worktree, and handoffs refused for a thread already moved and
  a thread that is not a session's; `core/worktrees.test.ts` the names, the decision's every
  refusal, the listings and the readers; `runtime/threadRuntime.test.ts` the session host refusing
  a deferred start. That a no's turn hands the SDK `settingSources:
  ["user"]` is harness-claude's test (`ClaudeAdapterV2.test.ts`, with title generation's in
  `ClaudeTextGeneration.test.ts`): the replay stands in for the adapter here.
  `machine/machineBundle.test.ts` builds the
  bundle, reads its metafile, stages it for this machine (real files, no metafile, the run-time
  packages, none of the SDK's own executables) and runs it from there: it starts and stops, it
  refuses to start without the SDK beside it, and a Claude session on a record that pins nothing
  runs a turn through the SDK the stage carries, on the fake `claude` on the `PATH` (and, answered
  no, on `nofolder-claude`, every run the SDK starts handed `--setting-sources=user` alone), or, with none
  there, ends its turn saying Claude Code is not installed. `machine/machineStage.test.ts` stages
  from a workspace of its own: a native build for the target and not another's, a target the
  install lacks refused with the install that adds it, an optional package in no install and not
  in the lockfile refused unless an override drops it (the workspace's own lockfile read too), the
  plan equal to the stage, the SDK's own executables never carried, an earlier stage replaced and
  nothing else cleared.

## Running it

```bash
pnpm --filter @consola/host test        # vp test run (Vite+), config in vite.config.ts
pnpm --filter @consola/host typecheck   # effect-tsgo (a root devDependency), over the root's tsconfig.base.json
node packages/host/src/session/main.ts session --dev --harness claude --cwd <folder>   # from the repo root
pnpm --filter @consola/host bundle      # dist/session/consola-host.mjs ("The bundle and the session template")
node packages/host/src/machine/main.ts --state-dir <dir>   # the machine host, on <dir>/socket/host.sock
pnpm --filter @consola/host bundle:machine   # dist/machine/consola-machine-host.mjs ("The machine host")
node packages/host/scripts/stage-machine.ts --out <dir>   # that bundle as the installer carries it
```

The host loads its Consola dependency, `@consola/runner-protocol`, from its built `dist/`, and
`template:build` loads `@consola/sandbox`'s, which a fresh checkout does not have. Build them once
first, and after changing either: `pnpm exec turbo run build --filter=@consola/host^...` (the
package's own `test` and `typecheck` through Turborepo do it for you, as `pnpm test` does).

### Seeing a conversation

No page draws a host on this Mac by itself any more: `@consola/agent-ui`'s dev page did, until
42.55 (CON-223) removed it. A session host's conversation shows in the cloud web app ("Local
cloud session demo", below), and the machine host's in the desktop app, which starts it (root
`AGENTS.md`, "Conversations Run on the Machine Host").

## Local cloud session demo

A cloud session by hand, on this Mac: the cloud app (`apps/cloud-api`) and its
web app run locally, and the runner, on the app's shared pool, starts each
session in an E2B sandbox. The automated version, with no credential and no
provider, is `packages/cloud-session-e2e`. Every secret below lives in a local
`.env`, which git ignores (`.env*`) and which is never committed; `pnpm install`
links a worktree's to the main checkout's.

Each process reads its own `.env`, made by copying the `.env.example` beside
it, which says what every line is for, how to make its value, and which value
must match another file's:

| File | Process | For the demo |
| --- | --- | --- |
| `apps/cloud-api/.env` | the API (3100) and the web app (5175), `pnpm dev:cloud` | its REQUIRED block (Google sign-in), Consola's GitHub App (`apps/cloud-api/README.md`, "Connect GitHub"), `CONNECTION_SECRETS_KEY`, and its RUNNER block: `RUNNER_SECRET`, `PASS_PRIVATE_KEY` and `SESSION_SECRETS_KEY` (no `RUNNER_WORKSPACE_ID`: the API refuses to start with one) |
| `apps/runner/.env` | the runner, through Node's `--env-file` (step 3) | `CONSOLA_RUNNER_SECRET`, `E2B_API_KEY` |
| `packages/sandbox/.env` | `template:build`, the sandbox package's live tests | `E2B_API_KEY`, only to rebuild the `consola-session` template |

The web app has no `.env`: it reaches the API on 3100. One value is shared:
the runner's `CONSOLA_RUNNER_SECRET` is the API's `RUNNER_SECRET`. The runner
holds no workspace's credential: each session's model key and git token come
with its claim. The template is built on Consola's account
(`sandbox-template/README.md` records its id); rebuild it after changing the
host's code or the template, and once from this host before a runner of the
pool starts a session on it, since its start script reads the session's git
token from the file the runner writes
(`pnpm --filter @consola/host template:build`, "The bundle and the session
template").

Then, from the repository root:

1. `pnpm dev:cloud` (the API on 3100, the web app on
   `http://localhost:5175`). Sign in with Google and make a workspace.
2. In its Settings, connect GitHub (an installation that covers the test
   repository), and enter the workspace's Anthropic key in Model keys: the
   pool offers Claude only with one, and hands it to the runner with each
   session, beside a git token it mints for the session's repository.
3. `pnpm exec turbo run build --filter=@consola/runner^...` once, then
   `node --env-file=apps/runner/.env apps/runner/src/main.ts --api-url http://127.0.0.1:3100`
   (`pnpm dev:cloud:all` does both). Its log on stderr says, as it starts,
   `runner runner-<id> takes up to 10 sessions (claude, codex) on template consola-session from http://127.0.0.1:3100`.
4. In the web app, make a factory (the + beside Factories), and on its
   definition Add a template (the code review team, whose orchestrator takes
   the message) and a `factory.yml` whose `repos:` lists the test repository,
   then Save. Open its New session and ask for something. The run it opens says
   "Starting the sandbox…" until the runner reports the host ready, then shows
   the chat. The web app starts no session on a repository without a factory.
   Its sandbox is created locked, so the chat
   reaches it only through the session gateway: set the API's `GATEWAY_SECRET`
   and `SESSION_GATEWAY_URL` (`apps/session-gateway/README.md`), and
   `pnpm dev:cloud:all` starts the gateway beside the API.

The check: ask it to add a line to the README and push a branch named
`consola/demo` (a factory's agents run in full access, so it asks for no
approval); the branch appears on GitHub, pushed with the session's own token.
Close the page, since a connected chat keeps the host from going idle. After 10
minutes, reopening the run shows its conversation with no composer ("This
conversation has ended…"), and E2B's dashboard lists no sandbox still running.
Stop, in the run's header, ends it at once.

## Licensing

`@consola/host` is AGPL-3.0-only, Consola's own code. The packages forked out of
t3 that it builds on keep t3's MIT licence (each with t3's `LICENSE`).

- The host runs the person's installed CLI with its existing login. It never
  shows a sign-in, never stores a credential, never reads a CLI's login file
  or token, and never sends one ("The host never reads a CLI's login", above);
  it reads Claude's account metadata (`.claude.json` `oauthAccount`
  organization and account ids), and the organization id reaches the browser
  in the provider snapshot. It reads Claude's `settings.json` files, whose
  `env` may hold an API key, and keeps only their non-secret `env` keys
  (`readClaudeSettingsEnv`, above). It passes `pathToClaudeCodeExecutable` for Claude,
  always, never leaving the SDK to find a Claude Code of its own.
- The Cursor SDK (`@cursor/sdk`) is never bundled into anything the host builds.
- `@anthropic-ai/claude-agent-sdk` is a closed-source SDK Consola uses as an
  ordinary dependency of `@consola/harness-claude` (root `AGENTS.md`,
  "Licensing"). The machine host's bundle holds none of it: the desktop
  installer carries its JavaScript beside the bundle, as an ordinary
  production dependency (the stage, "The machine host"; 42.34, CON-202). The
  session host's bundle holds it inline ("The bundle and the session
  template"), which only Consola's own deployments may do: that bundle and the
  `consola-session` template live only in Consola's own E2B account and are
  never published. Neither ever carries the SDK's own Claude Code
  executables. Local builds are fine.
- Fixtures and examples use Acme, Sprocket and the `sprocket` org, never real
  names.
