# AGENTS.md

This file guides coding agents working in `packages/orchestration`
(`@consola/orchestration`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/orchestration`.

## What it is

t3code's orchestration: what turns a harness's events into a thread's record.
Its core is t3's `orchestration-v2` (the orchestrator, the event ingestion, run
execution, provider sessions, the effect worker, title generation, the
projections and their stores), with its persistence (`persistence/`, SQLite),
the git it runs (`git/`, `vcs/`, `checkpointing/`, `workspace/`), its MCP apps
(`mcpApps/`: it saves an app's document, `McpAppSnapshot.ts`, and answers the
app's tool calls and context updates through the harness that ran the tool,
`McpAppRequests.ts`, `McpAppModelContext.ts`), and the server pieces those
reach (`config.ts`, `serverSettings.ts`, `provider/`'s registry, hydration and
host, `policy/`, `project/`, `textGeneration/`, …). It also holds what it uses
of the rest of t3's copy, which it was the last to import ("What it cut",
below): t3's `contracts` (`src/contracts/`) and `shared`
(`src/shared/`), the git half of `source-control-core`
(`src/sourceControl/core/`, with t3's GitHub definition in
`src/sourceControl/github/`) and `secret-provider-core`'s resolver
(`src/secrets/core/`).

It is what was left of t3's server, which was lifted into t3's copy (its
`apps/server`, the `t3` package) and re-exported from
`@t3tools/server-orchestration`, once Claude, Codex and Antigravity had left it
for their harnesses. The tree moved here whole, at the same layout, and was
cut down: both of those are gone. It is MIT, with t3's `LICENSE` (t3's
notice, verbatim): it is t3's code (root `AGENTS.md`, "Licensing").

`package.json`'s `version` is `0.1.13`, t3's server version at the last copy:
the files that report the server's version read it (`../package.json`), t3's
model manifest rates a harness's compatibility against it
(`provider/providerCompatibility.ts`, `t3CodeRange`). The host names its own version
(`HOST_VERSION`, `packages/host/package.json`).

## It names no harness

The host registers the harnesses and hands them in, so no import of the
orchestration can reach a harness or a closed-source SDK by accident. t3's
server named every harness; where it did, it now asks the host:

- **Drivers.** `provider/builtInDrivers.ts` is gone. Hydration takes its
  drivers from the caller: `ProviderInstanceRegistryHydration.layer({ drivers,
  infrastructure, includes })`, where `infrastructure` is what the drivers'
  adapters need that only their harnesses make (Claude's query runner, Codex's
  app-server client factory, the ACP registry's catalog), and
  `deriveProviderInstanceConfigMap(settings, drivers)`. Its settings watcher
  (`layerSettingsWatcher(changes, initial, drivers, includes)`, which the
  machine host composes) keeps to the same `includes`
  (`includedProviderInstanceConfigMap`), so a settings change never hydrates an
  instance the host left out.
  `ProviderOrchestrationAdapterInfrastructure.ts` keeps only the id allocator,
  so the chain t3 had from `RunExecutionService` to the Cursor SDK is cut.
- **Ports the host fills**, each a `Context.Reference` whose default knows no
  harness:
  - `orchestration-v2/ProviderTurnFailures.ts`: what a harness knows of its own
    failures, which a turn's start reads (a refusal before the prompt, a
    request it may have acted on, a failed native session reload, a failure
    code such as Codex's `invalid_encrypted_content`). By default none.
  - `provider/ProviderSettingsCatalog.ts`: each registered harness's settings
    form (its client entry's driver kind, label, settings schema and default
    instance, and a secret's destination field): which instance fields are
    secrets (`settingsSecrets.ts`, which keeps them out of the settings file
    and redacts them for clients) and which drivers a managed policy acts on
    (`policy/managedProviders.ts`; what a policy says of any other driver, in
    `allowedDrivers` or `instances`, is skipped with a logged warning, as a
    saved instance of a driver the host did not register is never hydrated, so
    a policy written for a machine with more harnesses still applies). By
    default none, so a host hands in a form for every driver it registers. An
    instance of a driver with no form here has no secret fields, so an
    unregistered harness's API key in the settings file (an Antigravity
    instance's `apiKey`, say) is neither moved to the secret store nor
    redacted for clients.
  - `provider/ModelManifest.ts`'s `ModelManifestChecks`: a harness's rule for
    its part of a fetched or cached manifest (Claude's adapter metadata). The
    bundled manifest is not checked here.
  - `terminal/Manager.ts`'s `TerminalProviderEnvironment`: what a harness adds
    to a terminal opened for one of its instances, and the managed install
    folders on its `PATH`. By default none; the session host runs no t3
    terminal (its `TerminalManager` is a stand-in), so it fills none.
  - `orchestration-v2/ThreadTitleModel.ts`: a thread's own title model, which
    title generation (`ThreadTitleRegenerationService`) asks before its
    project's and the server's (`textGenerationModelSelection`), handed the
    thread, its instance's driver and that configured model. t3 titles every
    thread of a project on one model and keeps one project per folder, so a
    host running one folder's threads on many instances (the machine host, on
    many accounts) hands in each thread's own. A thread's own model keeps to its
    instance: the router's fallback (`textGeneration/TextGeneration.ts`,
    `instanceOnly`) may try that instance's other models, never another
    instance. By default none, as t3 has it; `ON_THREAD_INSTANCE`, which the
    host fills it with, is the thread's own instance (`providerInstanceId`), on
    the configured model when that is on the instance, else on the driver's
    text model (harness-core's per-driver table, else its default model).
- **The usage hub** (t3's CLIProxyAPI usage sources, `usage/UsageLimitSources.ts`
  and `cliproxyApi.ts`), which no host composes, is gone; its reset fallback,
  which the ingestion reads, is `usage/UsageLimitResetFallback.ts`.

The host's compositions, the session host's and the machine host's, are
`packages/host/src/runtime/orchestration.ts` (`packages/host/AGENTS.md`, "The
thread runtime"), its harnesses and what it hands in are `runtime/drivers.ts`.

## The event log and its cleanup

Every change to a thread is appended to `orchestration_events`, then applied to the projections in
the same transaction. What a conversation shows is read from the projections; the log only serves
clients that catch up. So over a record in a file the host composes `persistence/DatabaseStorage.ts`,
which deletes old events (`ProjectionMaintenance.pruneEventStore`: a minute after it starts, then
every six hours, a stamp beside the database keeping a restart from scanning early) and gives the
freed pages back to the disk, 1024 a minute.

- **At least a day of events stays.** A pass deletes only up to where the log ended at a pass a day
  or more before.
- **Some events are never deleted**, because something reads them: a thread's `thread.created` (the
  legacy importer), a running run's `run.updated` (Codex's usage history), the newest event of each
  thread (its snapshot's sequence, and the next event's version), and an event whose prompt a
  later one borrows (`promptSequence`). A new reader of old events adds its own to that list in
  `pruneEvents`, or reads a projection.
- **Newest first.** An event goes before the one it borrows its prompt from, so a pass cut short, or
  read halfway, leaves no event that cannot be decoded.
- **The boundary comes first.** `prunedThroughSequence` is written before anything below it is
  deleted. Whoever replays events after a cursor asks for it before the read and again after it, and
  takes a snapshot when the cursor is below it.
- **Nothing rebuilds a projection from the log.** A migration that needs old values reads the
  projections. Only `testkit/ProjectionReplay.ts` replays a whole log, one that was never cleaned.
- **A command's receipt outlives its events**, so an id sent again is answered as already done, with
  its sequence and no events.
- **A pass also ends what a deletion left undone**: the content of a deleted thread whose own
  `thread-content.purge` could not run then, and an imported v1 thread's v1 events and receipts. It
  touches no thread that is not deleted, nor a deleted one that a live fork still shows.

## Its entry points

Every source file, by its path under `src/`
(`@consola/orchestration/orchestration-v2/Orchestrator.ts`), as the host named
the lifted files (`t3/<path>`) before, and `./testing` (`src/testing.ts`), the
replay test kit server-orchestration exported (`runOrchestratorV2Scenario`
and the scenario types, `ProviderReplayHarness`, `ProviderReplayFixtures`,
`ProjectionReplay`, `ReplayFixtureShared`, `ORCHESTRATOR_REPLAY_FIXTURES`).
A module under `testkit/`, a `….testkit.ts` and `./testing` are test kits: the
host's boundary test lets only its tests and `testing` ring name them.

The host imports no t3 package, so what it took from t3's copy comes from
here:

- `serverWire.ts`: t3's server wire beyond the thread, which the host serves its
  clients with (`WsRpcGroup` and `WS_METHODS`, the server config and its stream
  events, the environment and auth descriptors, the HTTP routes' contract,
  `EnvironmentHttpApi`, which the host's tests call its routes through, the
  socket ticket's answer, the client capabilities a socket's URL carries,
  and the terminal's refusal). It re-exports them from what the orchestration
  holds of t3's `contracts` (`src/contracts/`), so a host names them here,
  never a path inside it. It does not carry the answers of t3's session read
  or its not-found error, which only the host's routes t3's client called used.
- `config.ts` `layerEmbedded(baseDir)`: t3's `ServerConfig` for a program that
  runs the orchestration inside itself, with no HTTP server, browser or
  telemetry of t3's, over t3's paths under `baseDir`.
- `sourceControl/builtInDrivers.ts` gives the source-control registry its
  host and rate limit, and no forge (below).

## What it cut

Gone with the move: t3's production composition (`runtimeLayer.ts`'s
`layerProduction`, which only t3's server ran) and every file only it reached
(agent session scan and import, workflows, scheduled tasks' webhook URL
tokens, guest shares, worktree branch sync, usage-limit recovery, feedback,
issue trackers' services, peer links, the MCP toolkits no host serves, the
preview browser, HTML render, scratch thread promotion, …); agent MCP sign-in
(`mcpApps/McpSignIn.ts`), left behind on purpose; the dev
replay agent; and then every file nothing reached from the host's imports,
`./testing` and the tests. What is here is that closure, so it holds files no
host runs but a kept file names, or a test: the settlement service and the
pull request sync (`orchestration-v2/ThreadSettlementService.ts`,
`PullRequestSyncReactor.ts`), which only `ProjectionSettlement.test.ts` and
`SubagentProjection.test.ts` reach.

The database's cleanup came without t3's Storage settings, its status stream and
its repair of a stopped server's database, and it deletes no finished step or
tool output, which t3 does past 1 GiB.

It also cut what the fork left behind in t3's copy (the orchestration was the
last to import it, and the copy is gone):

- **t3's devices** (`device/`, with its Expo GraphQL modules), which only
  `orchestration-v2/ResourceCleanupService.ts`'s `layer` reached, and no host
  composed it: the port and its default, which cleans nothing up, stay. With
  them went the scheduled tasks' service (`scheduledTasks/`), the preview
  manager, `cli/sshHelper.ts`, and `ssh` and `tailscale`, whose Tailscale Serve
  helpers the managed policy's limits (`policy/managedLimits.ts`) no longer
  carry, as nothing called them.
- **Source control.** What the git it runs needs of `source-control-core`
  moved here (`sourceControl/core/`: the provider, host, rate limit, discovery,
  diff and definition modules, with their tests), and with it t3's GitHub
  definition (`sourceControl/github/`: pure data, a github.com remote's and a
  pull request URL's reading, so a repository's identity and a pull request's
  link read as t3 read them). The forges' clients (`source-control-github`,
  `-gitlab`, `-bitbucket`, `-azure-devops`, `-forgejo`, `-gitcafe`,
  `-tanstack-source`, `-cursor-origin`), the definitions' registry and the
  test kit stayed with t3: `sourceControl/sourceControlDefinitions.ts`
  registers no driver and GitHub's definition alone, so no host offers a
  forge's pull request views or actions, and every other forge's remote reads
  as an unknown host. Nor does a thread's title read a pull request or issue
  that the message it is made from links to: title generation still asks the
  registry (`textGeneration/ThreadTitleLinks.ts`), which resolves no link with
  no driver, where t3's GitHub driver added the linked item's title and body
  to the prompt. The feature flags only that registry read went too.
- **Secrets.** `secret-provider-core`'s resolver and its types moved here
  (`secrets/core/`); `secrets/secretProviderDefinitions.ts` registers no
  provider. Consola keeps secrets as names each runner binds, so 1Password
  (`secret-provider-onepassword`) and the definitions' registry stayed with
  t3: a settings write that names a secret provider is refused, and a secret
  reference in an instance's settings reads as unreadable.
- **`contracts` and `shared`**: what the orchestration (and the host, through
  `serverWire.ts`) reaches of them moved here with their tests, 52 of
  `contracts`' modules (`contracts/`, a barrel, `index.ts`, of those alone)
  and 63 of `shared`'s (`shared/`). What only t3's clients and the cut
  packages used stayed with t3, `shared`'s translated copies among them
  (`terminalLabelsCopy.ts`, `threadLinksCopy.ts`, whose tests read the links
  with a helper of their own). Where `harness-core` or `conversation` already
  holds a part of a module (`git`, `path`, `observability`, `preview`,
  `assistantCitations`, `composerContextReferences`,
  `orchestrationV2PendingBackgroundWork`, `sourceControl`, `threadSearch`), the
  orchestration keeps t3's whole module beside it, as it imported it before;
  sharing those parts is left to a later change.
- **Issue trackers** (`issue-tracker-linear`, `issue-tracker-jira`): nothing
  imported them any more, and they went.

## The port scanner

`preview/PortScanner.ts` finds the servers agents start. What an agent runs
carries `CONSOLA_THREAD_ID`, its thread (`AGENT_THREAD_ENV`): a CLI started for
one thread has it and hands it on, and Codex, whose one `codex app-server` runs
every thread, sets it on each shell it starts and does not carry it itself. While
something holds the scanner, every 3 s it lists the listening ports (`lsof`, or
`/proc` on Linux) and reads that variable from each new listener. It makes no
HTTP request unless a caller names addresses, and no caller of Consola's does.

- **macOS hides the environment of Apple's own programs** (`/usr/bin/ruby`,
  `/usr/bin/nc`), so a listener with no mark takes it from the nearest process
  above it that has one (`searchedParents`): at most 32 up, never the host
  itself or launchd. Two stay missed: an Apple program Codex runs, since
  nothing above it has a mark that can be read, and one whose parents have all
  exited.
- **Which command runs a server** is the harness's to say
  (`traceAgentCommands`, `ProviderHost`): the scanner reads, once per new
  listener, the files it and what started it print to (`lsof -d 1,2`) and the
  variables the harnesses name their commands by, and asks on every scan. Claude
  knows the output file it gave the command, and Codex its `CODEX_TOOL_CALL_ID`.
  The scanner names no harness.
- **A machine that cannot be read** (`lsof` or `ps` fails or times out) keeps the
  last known list for 30 s: unknown is not empty. `check` fails instead, which a
  stop uses.
- **Never listed:** an agent CLI itself (the host started it directly) and a
  browser an agent drives (`--remote-debugging-port`).
- **A stop** reads the machine again, signals only a server on the list, never
  one a command runs, and never a group that holds the host, an agent CLI or a
  shell the host started (`stoppable` says so on the list).

Only the machine host composes it (`packages/host/AGENTS.md`, "What the agent
has running").

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- a source file imports, among packages, only what it builds on
  (`@consola/harness-core`, `@consola/conversation`, `effect`,
  `@effect/platform-node`, `@effect/platform-node-shared`), its libraries
  (`@ff-labs/fff-node`, `character-entities`, `character-entities-legacy`,
  `ffi-rs`, and the markdown pipeline, character widths and signatures its
  `shared/` uses: `LIBRARIES` in the test), Node's builtins by their `node:`
  names, and no `@t3tools/*` package; never a `@consola/harness-*` package but
  harness-core, the Claude Agent SDK or the Cursor SDK, and never test code;
- test code (the tests, `testkit/`, `*.testkit.ts`, `src/testing/`,
  `src/testing.ts`) may also import its `devDependencies` (the test runners,
  `@consola/harness-testing`, `@consola/codex-protocol`), and a harness by its
  `testing` entry alone
  (`@consola/harness-claude/testing`, `harness-codex/testing`,
  `harness-antigravity/testing`), never its `server` or `client`;
- from every source file, through each workspace package it imports and every
  file those reach, no chain imports a harness or an agent SDK;
- every Effect key starts with `@consola/orchestration/` (effect-tsgo's
  `deterministicKeys` checks the path part too);
- `package.json` is private and MIT, and its `dependencies` name no harness,
  no SDK and nothing off those lists; its `LICENSE` begins with t3's MIT
  notice (`MIT License`, `Copyright (c) 2026 T3 Tools Inc.`), as each
  harness's does.

## Its tests

The ingestion, projection and run tests of the lifted tree
(`orchestration-v2/*.test.ts`), the replay scenarios
(`orchestration-v2/testkit/fixtures/<scenario>/`: each scenario's input and,
per driver, its transcript and expected projection, paired in
`fixtures/index.ts`; only Claude's and Codex's transcripts were lifted) run
through the orchestrator by `ClaudeReplayFixtures.integration.test.ts` and
`CodexReplayFixtures.integration.test.ts` (over
`ClaudeOrchestratorReplayHarness.ts` and `CodexOrchestratorReplayHarness.ts`,
which wrap each harness's replay kit), the cases of the harnesses' tests that
need the orchestrator (`ClaudeOrchestration.integration.test.ts`,
`CodexReplayRuns.integration.test.ts`), the registry's merges of Antigravity's
snapshots (`provider/ProviderRegistry.antigravity.test.ts`, from t3's
`AntigravityProvider.test.ts` at `c1bc3845`), text generation's routing
(`textGeneration/TextGeneration.test.ts`, a title kept to its instance
included), where a thread's title goes
(`orchestration-v2/ThreadTitleRegenerationService.test.ts`: its own title
model before its project's and the server's), the manifest's fallback to its
bundled policy (`provider/ModelManifest.test.ts`) and a managed policy that
names drivers the host does not register (`policy/managedProviders.test.ts`), and the
tests of what it took from t3's copy, beside their modules (`contracts/`,
`shared/`, `sourceControl/core/`, `sourceControl/github/`, `secrets/core/`).
One of them assumes Linux and runs there alone, saying why: 6,000 nested
quotes overflow macOS's smaller stack in unified's walk
(`shared/threadLinks.test.ts`).

The toolchain is t3's, as the harnesses': Effect 4, Vite+ for tests and
`effect-tsgo` (a root devDependency) for types, over the root's
`tsconfig.base.json` alone, t3's compiler options and Effect rules, whose
overrides for tests and test kits match paths from the root, so they reach the
package's tests and `testkit/`; `vite.config.ts` keeps t3's test settings and
its setup files (`src/testing/`).

```bash
pnpm --filter @consola/orchestration test        # vp test run
pnpm --filter @consola/orchestration typecheck   # effect-tsgo tsrs --noEmit
```

CI checks it in the per-package matrix (`.github/scripts/ci-scope.mjs`) and
`pnpm test` runs it. Biome, Oxlint and CodeQL read it like Consola's own code
(`biome.jsonc`, `oxlint.config.mts`, `.github/workflows/codeql.yml`); the rules
t3's code has a backlog of warn in the forks alone (`oxlint.config.mts`,
`FORKS`). t3's names in it are Consola's
(identifiers, messages, metrics, temporary folders' prefixes, the variables the
harnesses and it share). What keeps t3's name keeps it for a reason (root
`AGENTS.md`, "The packages forked out of t3code"): `_t3/` option ids, the MCP server `t3-code`
and its tools, `t3.json`, `refs/t3/` checkpoints, the variables t3's own tools
read (`T3CODE_HOME`, `T3CODE_FEATURE_FLAGS`, …), and t3's own product areas,
which the plan leaves behind (`cloud/`, `cli/`, `desktopUpdate/`, `telemetry/`,
`serviceLauncher.ts`).
