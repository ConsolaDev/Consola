# AGENTS.md

This file guides coding agents working in `packages/harness-claude`
(`@consola/harness-claude`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`.
Paths below are relative to `packages/harness-claude`.

## What it is

Claude as a harness: t3code's Claude adapter (`ClaudeAdapterV2`), its driver
(`ClaudeDriver`) and the Claude files around them, over the Claude Agent SDK. In
t3, Claude lives inside its server; Track 0 lifted the server files it needed
into the copy of t3 (its `apps/server`). 42.11 (Linear CON-179) of project 42
("The t3 fork") forked them out of the last copy of t3 (at t3's `c1bc3845`), so
Claude is a package of its own for the first time. The host registers its
driver (`packages/host/src/runtime/drivers.ts`); the orchestration (42.14,
CON-182, `@consola/orchestration`) never names it.

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

## Its entry points

- `./server` (`src/server.ts`): `ClaudeDriver` (and `ClaudeDriverEnv`), the
  adapter's module as `ClaudeAdapterV2` (`layerQueryRunner`,
  `ClaudeAgentSdkQueryRunner`, `CLAUDE_DEFAULT_INSTANCE_ID`, …),
  `CLAUDE_PROVIDER`, `CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL`,
  `createClaudeAdapterV2`, and what t3's server and the host's tests read of
  Claude: `makeClaudeEnvironment` (the terminal's), `ClaudeResetCredits`,
  `claudeRefusedBeforePrompt` (`server/turnFailures.ts`: the refusals before a
  prompt t3's turn start named itself, which the host hands the orchestration),
  `hasValidClaudeManifestAdapters` (the model manifest's check of Claude's
  adapter metadata), `claudeUsageResponseToLimits` and `windowLimitsModel`
  (the usage limit sources'), and what the machine host's folder-trust rule
  reads of Claude (`server/ClaudeFolderTrust.ts`, CON-234):
  `readClaudeFolderTrust` (whether Claude Code's own record, the config
  folder's `.claude.json`, trusts a folder, walked as Claude Code walks it and
  "untrusted" wherever it is not sure) and `readClaudeFolderFiles` (what
  Claude Code would load as a folder's own, relative to it: `CLAUDE_FOLDER_FILES`
  in the folder, a worktree's main checkout's `.claude/settings.local.json`,
  the project memory of the folders above it up to `/`, `CLAUDE_MEMORY_FILES`,
  and their skills up to the repository's root, never the home folder's own
  `.claude`, which is the user's), and `claudeLaunchArgPathsInFolder`
  (`server/ClaudeLaunchArgPaths.ts`: the values of an instance's launch
  arguments that could make Claude Code read or write inside the working
  folder, parsed as the adapter parses them, `parseCliArgs` with
  `claudeLaunchArgParseOptions` and the `--add-dir` and `--plugin-dir` readers,
  for the flags Claude Code 2.1.332's `--help` lists that read or write a file:
  `--settings`, `--agents`, `--mcp-config`, `--system-prompt-file`,
  `--append-system-prompt-file`, `--debug-file`, `--add-dir`, `--plugin-dir`.
  It fails closed: it keeps only an absolute path, a `~/` one where the adapter
  reads the file itself, and, for the three flags that take one, a JSON object
  that opens with `{` and that `JSON.parse` reads whole, as every reader of
  them does; an array, JSON that does not parse, a relative path and a bare or
  empty value are named). Node code,
  and the SDK with it.
- `./settings` (`src/settings.ts`): `ClaudeSettings`, which harness-core
  defines with the other built-in harnesses' settings. Its hidden
  `settingSources` names the Claude Code setting sources an instance loads
  (absent, all three): the adapter hands them to the SDK for every turn
  (`makeClaudeQueryOptions`, where a `--setting-sources` launch argument then
  never reaches the CLI), title generation passes `--setting-sources`, the
  capability probe hands them to the SDK too (`probeClaudeCapabilities`, the
  machine's and a folder's: a folder's settings run commands as Claude Code
  reads them, its `apiKeyHelper` and with Bedrock `awsAuthRefresh` and
  `awsCredentialExport`, with hooks disabled, as CON-234's review saw with
  Claude Code 2.1.332; `ClaudeCapabilitiesProbe.test.ts` checks it with a
  stand-in CLI), and the adapter's and driver's own reads of settings
  (`claudeResolvedSettingSources`: mode availability, the subagent cache TTL,
  model routes; the settings files a turn's env overrides are read from,
  `settingsFilesByPrecedence`; and the skills the composer lists,
  `discoverClaudeSkills`, none of the folder's on an instance that loads
  neither `project` nor `local`) read those alone. The machine host sets `["user"]` on an
  instance for folders the person said no to, which then loads nothing from
  the folder (`packages/host/AGENTS.md`, "Folder trust").
- `./client` (`src/client.ts`): what a view reads of Claude, browser-safe (no
  Node module, no SDK, nothing of `server/` or `testing`): `claudeClient`, its
  label, model families and settings form (`defineProviderClient`; t3's entry
  in `client-runtime`'s `providerClients` had no icon, and this has none), and
  the words of Claude's resume compaction question (`claudeCompaction.ts`, from
  t3's `shared`), which the adapter asks and a view recognises.
  `conversation-client` (42.24, CON-192) reads it (`providerClients.ts`), and
  so does the host (`runtime/drivers.ts`). `client-runtime` and `agent-ui`'s
  copy of t3's chat read it too, until 42.55 (CON-223) removed both.
- `./testing` (`src/testing.ts`): the replay kit, for tests only
  (`src/server/ClaudeAdapterV2.testkit.ts`). `ClaudeReplayHarness` decodes a
  recorded Agent SDK transcript and makes the adapter that plays it
  (`makeAdapter`: `createClaudeAdapterV2` over the replay, on the caller's
  `ProviderHost` and MCP sessions, in the caller's scope, where a transcript
  not played to its end fails as the scope closes);
  `makeClaudeRestartReplayHarness` shares one replay across restarts;
  `recordClaudeAgentSdkReplayTranscript` records one from a real `claude`;
  `makeTestClaudeAdapterHost` and `testAttachmentRelativePath` are a unit
  test's host (attachments at `<id><extension>`, MCP apps saved as
  `<attachment id>.html`, no settings). The orchestration's replay harness
  builds its registry over `ClaudeReplayHarness`
  (`packages/orchestration/src/orchestration-v2/testkit/ClaudeOrchestratorReplayHarness.ts`),
  and the host's replay tests hand its adapter to the host's own driver
  (`packages/host/src/testing/replay.ts`).

## What it asks of its host

Where t3's Claude reached into the server, it asks harness-core instead, and
the host (the orchestration and the session host, since 42.14) fills
it:

- **`ProviderHost`** (`@consola/harness-core/server/ProviderHost`):
  `paths` (the state, provider status and attachments folders, in place of
  t3's `ServerConfig`), `settings` (`ProviderHostSettings`, in place of t3's
  `ServerSettingsService`: when to compact an idle thread,
  `resolveIdleCompaction` over `compactIdleThreads`, `idleCompaction` and the
  instance's own `idleCompaction`), `resolveAttachmentPath` and
  `resolveExtractedTextPath` (in place of the server's attachment store and
  `DocumentText`), `snapshotMcpApp` (in place of `mcpApps/McpAppSnapshot.ts`),
  `trackAgent` and `AGENT_THREAD_ENV` (in place of the port scanner's
  `PortDiscovery`) and `processIdentities` (in place of the desktop's native
  telemetry client). `createClaudeAdapterV2` reads it, `layerQueryRunner`
  requires it, and the adapter takes its pieces as `ClaudeAdapterHost`
  (`makeClaudeAdapterV2`'s `host`, which a `ProviderHost` satisfies).
- **harness-core's services and helpers**, one copy for every harness and the
  server: `ProviderInstallationGate`, `ProviderProcesses` (the Reference; the
  server's `process/providerProcesses.ts` provided it until 42.14, so Claude never reaches
  the ACP runtime that one uses), `resetCreditCoordinator`, `processRunner`,
  `ProviderTextDeltaCoalescer`, `providerEventLogging`
  (`shouldPersistProviderEvent`, `boundProviderEventForLogging`),
  `shared/mcpElicitation` (`toMcpElicitationResponse`, which Codex's card reads
  too), `modelManifest` (the bundled manifest's catalogs: Claude's bundled
  catalog is `bundledProviderCatalog("claudeAgent")`), and the ones it already
  read (`ModelCatalog`, `McpProviderSessions`, `AgentScope`, `IdAllocator`, …).

### MCP apps

The capture stays here (`captureClaudeMcpApp` in `ClaudeAdapterV2.ts`): an MCP
tool whose `_meta.ui.resourceUri` names a `ui://` document is read through the
CLI's own MCP connection (the SDK's `readMcpResource`), Consola's own server's
(`t3-code`) included, since 42.47 (CON-215: t3 skipped that server's tools, and
Consola's own app tools are served on it, `packages/host/AGENTS.md`, "Consola's
MCP server and its apps"), and the host saves it
(`ProviderHost.snapshotMcpApp`, the orchestration's, with the tool's content
security policy), its reference going into the tool's output. A host without
`snapshotMcpApp` draws no app: the tool stays a plain tool row, and the adapter
logs a warning naming the server, the tool and the document. The
runtime's `mcpApps` (`listTools`, `callTool`, `readResource`) are
harness-core's optional MCP app methods, which the orchestration's
`McpAppRequests` calls for an app's requests (42.42, CON-210; the host serves
them for its session's thread, and `@consola/conversation-ui` draws the app).
Recorded CLIs predate MCP Apps, so a replay answers the CLI's MCP connection
itself when a test hands `makeAdapter` a stand-in (`ClaudeReplayMcp`: its
status, resource reads, tool calls and permission rules, and `connect`, which
hears the servers the adapter hands the CLI as a query opens, so a stand-in can
forward to a real server at that address with that credential), and `holdOpen`
keeps the CLI's session open after the recording's last frame, as a live CLI
waits, so an app's calls find it running (`@consola/host`'s
`testing/mcpAppReplay.ts`). `onOutbound` sees every frame the adapter sends
the SDK before it is checked against the recording, so a test reads a prompt
that is not the recording's (`@consola/host`'s machine-host test finds an
uploaded image's block in it).

A thread's MCP session that names its capabilities and leaves `orchestration`
out (the Consola host's interactive sessions, whose server serves Consola's
app tools alone) gets no orchestration instructions in its system prompt
(`makeClaudeQueryOptions`' `orchestrationToolsAvailable`): t3's instructions
teach `delegate_task` and the rest, which that server does not have. Nor does
it get the agent feedback line (`t3_feedback`) or the pull request linking
block (`link_pull_request`, `watch_pull_request`, ...), whose tools are t3's
too. A session with none named (t3's own server) or with `orchestration` (an
agent run) gets them as before.

### MCP servers a session alone may use

A thread's MCP session may carry other servers beside Consola's own
(`McpProviderSessionConfig.servers`, harness-core's: a cloud agent run's, each
through the relay, CON-269) and say its CLI loads no other
(`onlyTheseServers`). `claudeMcpQueryOverrides` hands them to the CLI with
Consola's (`t3-code`), which is set last so none replaces it, and drops one
named as Consola's own (`isOwnServerName`); all of them go over stdin
(`mcp_set_servers`), never `--mcp-config`. With `onlyTheseServers` the query
runs with `strictMcpConfig` (`--strict-mcp-config`: no `.mcp.json` or user
config adds a server) and `ENABLE_CLAUDEAI_MCP_SERVERS=false` in its
environment (no claude.ai connector), on every turn, and a live query opened
without it is never reused for one (`claudeEffectiveQueryPolicyKey`).

**A server that does not connect is never silent.** With `onlyTheseServers`, the
open asks the CLI how each named server stands (`mcpServerStatus`) once it has
registered them, and waits while one is still connecting. Those not connected
are taken away and added again, once. If one still is not connected, the open
fails with `ClaudeMcpServersUnavailableError`: the turn does not run, and the
conversation says which servers. Consola's own server counts too. The error
names servers and nothing else, since a server's error can quote a header. It is
a refusal before the prompt (`claudeRefusedBeforePrompt`), and its words reach a
person only because `harness-core`'s `failure.ts` lists it. Any other session
goes on without a server that failed, as t3's do. The check runs as a query
opens, not between the turns of one already open: there, a lost server's calls
fail in words the agent hears.

The servers'
headers hold a credential: `loggedClaudeQueryOptions` says only that
there are servers and that strict mode is on. The replay kit's `connect` hears
the servers, and whether the CLI is told to load no other, before the open is
held to the recording (`@consola/host`'s `testing/relayCliSession.ts`).
Tests: "gives a session's other servers beside Consola's own" and "MCP servers
a session alone may use" in `ClaudeAdapterV2.test.ts` (the spawn holds
`--strict-mcp-config` and the connectors off, and no token).
### Command titles

Claude says what a command is for in its tool's `description` (`Bash` and
`Monitor`). The adapter makes it the item's title from the moment the call
starts (harness-core's `commandDescription`: one line, no control or invisible
characters, at most 200 characters), so a conversation's row reads "Run the
tests" rather than the command. The command stays the item's `input`.
The title is the agent's own words: a label to show, never a reason to trust
the command. An approval always shows the command itself.

### What an edit changed, and how a command failed

- **An edit's lines** (`additions` and `deletions`, `server/claudeEditCounts.ts`)
  are set on an edit that went well, and only when its count is sure. They come
  from the patch in Claude's structured result. A new file's come from its
  content, and a notebook cell's from its source before and after. A subagent's
  edit has no structured result: its two texts are counted only where nothing
  around them could change the count. Everything else (an edit held for review,
  a file too large for Claude to compare, several edits with no patch) has none.
  The work is bounded.
- **A failed command's `exitCode`** is read from Claude's own form alone: a Bash
  result that is an error and whose first line is `Exit code N`, from 1 to 255.
  A command that was stopped or refused has none. Readers trust it over the
  output's text (`commandIndicatesFailure`), so nothing else sets it.

### Commands Claude leaves running

- **Their output is read on demand** from Claude's output file
  (`server/ClaudeTaskOutputTail.ts`). A command the turn waits on is followed as
  it runs and ends with its call, as before. One left running, from the start or
  moved there while it ran (`task_updated`, the roster, or its result's
  `backgroundTaskId`), is read only while somebody follows it, from the last 256
  KiB (`commandOutput`), until its task ends: its notification, gone from the
  roster, or the process ending. `command_output.background` tells the
  orchestration it goes on past its settled item (`CommandOutputHub.background`).
- **A moved command is on the roster before its call settles**, so it never reads
  as ended in between, as Claude's own roster lists it next: nothing is awaited.
- **Which command a process is part of** (`traceAgentCommands`): the one whose
  output file it, or what started it, prints to.
- **One is stopped alone** (`stopCommand`, the SDK's `stopTask`), only when
  Claude's own roster lists it as a background command or monitor. Its end wakes
  nobody: the notification is neither buffered nor held. One that has just ended
  needs no stop. A foreground command is refused, since nobody has checked that
  Claude can end one alone.
- **A command that ended** while Claude has still to be told of it stays on the
  thread's roster, marked `ended`.

### The Claude Agent SDK

`@anthropic-ai/claude-agent-sdk` is closed source: an ordinary npm dependency
of this package (root `AGENTS.md`, "Licensing"; `LICENSE-EXCEPTION`). The
desktop installer carries its JavaScript beside the machine host's bundle, as
an ordinary production dependency (`packages/host/scripts/stage-machine.ts`,
42.34), and the session host's bundle holds it inline
(`packages/host/scripts/bundle.ts`), which only Consola's own template may do.
Its native Claude Code executables never ship: the workspace never installs
them (`pnpm-workspace.yaml`'s overrides), the adapter always hands the SDK
`pathToClaudeCodeExecutable` (`makeClaudeQueryOptions`: the instance's
`binaryPath`, else `CLAUDE_DEFAULT_BINARY`, the person's or the template's own
`claude` on the `PATH`; left unset, the SDK would look for its own), the host's
`bundle.test.ts` finds none of them among the bundle's inputs, and the desktop
build fails on one in the app. A turn whose CLI failed to start because its
executable is not there (`claudeExecutableIsMissing`, asked only then) fails
with `ClaudeCodeNotFoundError`, which says Claude Code is not installed on the
`PATH`, or at the binary path, and what to do (harness-core's `failure.ts`
shows its message). A script entry (`isClaudeScriptEntry`: `.js`, `.mjs` and
the others the SDK runs through node, such as npm's `cli.js`) is there when it
is a file, read from the session's folder, since it is neither executable nor
on `PATHEXT`. No browser bundle holds it: a browser reads `./client`
alone, and every browser build Consola makes fails on an import of the SDK, or
of this package's `server` or `testing` (`browserBundleGuard`,
`tools/closed-source-sdks.mjs`). The SDK is a `dependencies` entry of this
package and of no other (`.github/scripts/check-closed-source-sdks.mjs`).

The adapter reads a conversation it resumes in a worker of its own
(`src/server/claude-history-worker.ts`, beside the adapter, as
`./claude-history-worker.ts` from source and `./claude-history-worker.mjs` in a
bundle), since the SDK reads `CLAUDE_CONFIG_DIR` from the process. The session
host's bundle builds `dist/session/claude-history-worker.mjs` from that file,
beside its `consola-host.mjs`.

## Where each file came from

Every file moved whole (`git mv`, its history follows) into `src/server/`,
flat, from t3's lifted server (its `apps/server/src`):
`orchestration-v2/Adapters/` (`ClaudeAdapterV2.ts` with its test and test kit,
`ClaudeAgentSdkQueryRunner.test.ts`, `ClaudeTaskOutputTail.ts`,
`claudeWorkflowProgress.ts`, with their tests), `orchestration-v2/`
(`unknownField.ts`, `workflowAgentAnswers.ts`, `workflowAgentTranscript.ts`,
`workflowFileRead.ts`: only Claude read them), `provider/` (`ClaudeCodeModelRoutes`,
`ClaudeModelCatalog` with its fixtures, `ClaudeModelManifest`, `ClaudeProvider`,
`ClaudeTurnTokenUsage`, `claudeResetCredits`, `claudeUsageLimits`, and
`ClaudeCapabilitiesProbe.test.ts`), `provider/Drivers/` (`ClaudeDriver`,
`ClaudeExecutable`, `ClaudeHome`, `ClaudeMaintenance`, `ClaudeSkillDispatch`,
`ClaudeSkills`, `claudeUsage`), `claude-history-worker.ts`,
`claudeHistoryWorker.ts`, `claudeModelOptions.ts`,
`textGeneration/ClaudeTextGeneration.ts` and `process/SpawnWorker.ts` (only
Claude spawns through it). `src/claudeCompaction.ts` came from t3's `shared`.
`src/testing/` holds copies of the setup files t3's root test config ran
(`longTempDir.ts`, `providerEnv.ts`; `gitEnv.ts` reads harness-testing's
`gitRepositoryEnv`), as harness-core and harness-testing have.

**Changed**, besides import paths:

- The server's reach became harness-core's (above): the adapter's options take
  `host` (`ClaudeAdapterHost`) beside `attachmentsDir`, `createClaudeAdapterV2`,
  `ClaudeDriver` and `makeClaudeTextGeneration` read `ProviderHost` in place of
  `ServerConfig`, `layerQueryRunner` requires `ProviderHost` in place of
  `PortDiscovery`, and `resolveClaudeModelCatalog`'s fallback is the bundled
  manifest's catalog from harness-core.
- Every Effect key starts with `@consola/harness-claude/`
  (`server/ClaudeAdapterV2/ClaudeAgentSdkQueryRunner`,
  `server/ClaudeExecutable/ClaudeExecutableFileCheck`,
  `server/workflowAgentTranscript/WorkflowAgentTranscriptReadObserver`).
- The test kit makes an adapter (`ClaudeReplayHarness.makeAdapter`) where it
  made the orchestration's registry of one (`ClaudeOrchestratorReplayHarness`,
  which stays with the orchestration, over it).
- The tests take a host from the test kit (`makeTestClaudeAdapterHost`) and
  harness-testing's `TestProviderHost`, where they took t3's `ServerConfig` and
  the port scanner's test layer, and `DEFAULT_PROVIDER_HOST_SETTINGS` where
  they took `contracts`' `DEFAULT_SERVER_SETTINGS`.

42.51 (CON-219) gave t3's names in it Consola's: identifiers (`CONSOLA_…`
constants), messages, the variable an agent's commands are given
(`CONSOLA_THREAD_ID`) and temporary folders' prefixes (`consola-claude-`). What
keeps t3's name keeps it for a reason (root `AGENTS.md`, "The packages forked
out of t3code"): above all the MCP server t3's adapters give an agent
(`t3-code`) and its tools (`t3_thread_send`, …), which models are taught and
records hold.

### What stayed with the orchestration

The orchestrator's tests of Claude stayed in the lifted server and went with
the orchestration (42.14, CON-182, `packages/orchestration`, whose own tests
hold the replay scenarios): they run t3's orchestrator, which this package
never imports.

- `orchestration-v2/testkit/ClaudeReplayFixtures.integration.test.ts`: the 35
  replay scenarios (`fixtures/*/claude_transcript.ndjson`, with each scenario's
  input and expected projection) dispatched to the orchestrator over
  `ClaudeOrchestratorReplayHarness`. A scenario is the orchestration's: its
  commands, its transcripts per harness and the projections they make sit
  together under `fixtures/`, for every harness alike.
- `orchestration-v2/testkit/ClaudeOrchestration.integration.test.ts`: a todo
  list projected from task-tool frames, a case of `ClaudeAdapterV2.test.ts`
  that needed the server. Its other case there, the read-only allowlist against
  t3's MCP toolkits, left with the toolkits (no host serves them).

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- a source file imports only `@consola/harness-core` and
  `@consola/conversation` among workspace packages (by name or an entry point,
  never a path inside one), the Claude Agent SDK, `effect`, the Node platform
  (`@effect/platform-node`, `@effect/platform-node-shared`), `diff`, `yaml`,
  Node's builtins by their `node:` names and its own files: never `@t3tools/*`,
  `t3/…` (the lifted server), another harness, the orchestration,
  `codex-protocol` or the host;
- the browser side (`client.ts`, `settings.ts`, `claudeCompaction.ts`)
  imports harness-core's contract side, the wire, `effect/Schema` and its
  other browser-side files only, and what `client.ts` reaches is exactly
  those;
- no source file imports test code (a test, `src/testing/`, the replay kit:
  `*.testkit.ts`, `*.testFixtures.ts` and `testing.ts`), which may also import
  the package's `devDependencies`, `@consola/harness-testing` among them (by
  its entry points);
- every Effect key it declares starts with `@consola/harness-claude/`;
- `package.json` is private and MIT, depends on exactly those packages, lists
  harness-testing in `devDependencies` (CI's `lint` job checks no package lists
  it elsewhere) and exports its four entry points.

## Toolchain and checks

The fork keeps t3's toolchain, as harness-core does: Effect 4 (`effect` from
the workspace catalog), Vite+ for tests and `effect-tsgo` (a root
devDependency) for types, over the root's `tsconfig.base.json` (t3's compiler
options and Effect rules), with t3's server `lib`; `vite.config.ts` keeps t3's
test settings and setup files.

```bash
pnpm --filter @consola/harness-claude test        # vp test run
pnpm --filter @consola/harness-claude typecheck   # effect-tsgo tsrs --noEmit
```

The tests need no `claude` on the PATH and no Claude login (fake CLIs, mocked
SDK calls and replays). They pass on macOS too (since 42.52, CON-220): the
`ClaudeSkills.test.ts` case that compares paths works in the temporary folder's
real path (macOS reaches it through the `/var` → `/private/var` link), and the
one that makes `pstack` and `PSTACK` folders, which a case-insensitive volume
takes for one, runs on Linux only.

CI checks it in the per-package matrix (`.github/scripts/ci-scope.mjs`), and
`pnpm test` runs it. Since 42.52 (CON-220), Biome, Oxlint and CodeQL read it
like Consola's own code (`biome.jsonc`, `oxlint.config.mts`,
`.github/workflows/codeql.yml`); the rules t3's code has a backlog of warn in
the forks alone, each with its Linear issue beside it (`oxlint.config.mts`,
`FORKS`).
