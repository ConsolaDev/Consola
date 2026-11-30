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
host, `policy/`, `project/`, `textGeneration/`, …).

It is what was left of t3's server, which Track 0 lifted into
`vendor/t3code/apps/server` (the `t3` package) and re-exported from
`@t3tools/server-orchestration`, once Claude, Codex and Antigravity had left it
for their harnesses. 42.14 (Linear CON-182) of project 42 ("The t3 fork") moved
the tree here whole, at the same layout, and cut it down: both of those are
gone. It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code
(root `AGENTS.md`, "Licensing").

`package.json`'s `version` is `0.1.13`, t3's server version at the last copy:
the files that report the server's version read it (`../package.json`), t3's
model manifest rates a harness's compatibility against it
(`provider/providerCompatibility.ts`, `t3CodeRange`). The host names its own version
(`HOST_VERSION`, `packages/host/package.json`) since 42.51 (CON-219).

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

## Its entry points

Every source file, by its path under `src/`
(`@consola/orchestration/orchestration-v2/Orchestrator.ts`), as the host named
the lifted files (`t3/<path>`) before, and `./testing` (`src/testing.ts`), the
replay test kit server-orchestration exported (`runOrchestratorV2Scenario`
and the scenario types, `ProviderReplayHarness`, `ProviderReplayFixtures`,
`ProjectionReplay`, `ReplayFixtureShared`, `ORCHESTRATOR_REPLAY_FIXTURES`).
A module under `testkit/`, a `….testkit.ts` and `./testing` are test kits: the
host's boundary test lets only its tests and `testing` ring name them.

The host names nothing of t3's copy (42.17, CON-185), so what it took from it
comes from here:

- `serverWire.ts`: t3's server wire beyond the thread, which the host serves its
  clients with (`WsRpcGroup` and `WS_METHODS`, the server config and its stream
  events, the environment and auth descriptors, the HTTP routes' contract,
  `EnvironmentHttpApi`, which the host's tests call its routes through, the
  answers of t3's auth routes, the client capabilities a socket's URL carries,
  and the terminal's refusal). It re-exports them from `@t3tools/contracts`, so 42.54
  moves what is behind it and the host does not change.
- `config.ts` `layerEmbedded(baseDir)`: t3's `ServerConfig` for a program that
  runs the orchestration inside itself, with no HTTP server, browser or
  telemetry of t3's, over t3's paths under `baseDir`.
- `sourceControl/builtInDrivers.ts` provides t3's feature flags itself (read
  from `T3CODE_FEATURE_FLAGS` in `HostProcess.Environment`), the one service
  here that reads them, and already gave the rate limit its registry needs.

## What it cut, and what is left for 42.54

Gone with the move (42.14): t3's production composition (`runtimeLayer.ts`'s
`layerProduction`, which only t3's server ran) and every file only it reached
(agent session scan and import, workflows, scheduled tasks' webhook URL
tokens, guest shares, worktree branch sync, usage-limit recovery, feedback,
issue trackers' services, peer links, the MCP toolkits no host serves, the
preview browser, HTML render, scratch thread promotion, …); agent MCP sign-in
(`mcpApps/McpSignIn.ts`), left behind as 42.50 (CON-218) decided; the dev
replay agent; and then every file nothing reached from the host's imports,
`./testing` and the tests. What is here is that closure, so it holds files no
host runs but a kept file names: the scheduled tasks' service
(`scheduledTasks/ScheduledTaskService.ts`, with `scheduling/` and its webhook
helpers) stays because `orchestration-v2/ResourceCleanupService.ts`'s `layer`
reads it, though the session host composes no such layer and takes
`ResourceCleanupService`'s default, which cleans nothing up.

What it still imports of t3's copy (`vendor/t3code`), which 42.54 (CON-222)
cuts (the boundary test's `LEFT_BEHIND`):

- `@t3tools/contracts` and `@t3tools/shared`, everywhere: the parts of the wire
  and the Node helpers not yet split by side. `shared`'s Node half has not
  moved here yet; 42.54 moves what the orchestration uses, and what
  `serverWire.ts` re-exports for the host.
- `@t3tools/source-control-*` (core, definitions and the eight forges): the git
  it runs and the pull request views over the forges, in `git/GitManager.ts`,
  `vcs/GitVcsDriver.ts`, `vcs/VcsProcess.ts`, `project/RepositoryIdentityResolver.ts`,
  `orchestration-v2/Orchestrator.ts`, `orchestration-v2/PullRequestSyncReactor.ts`,
  `pullRequest/` and `sourceControl/`. Consola has its own GitHub connection;
  the git it runs moves here, the forges go.
- `@t3tools/secret-provider-*` (core, definitions, 1Password): secret references
  in settings, in `secrets/`, `provider/ProviderInstanceRegistry.ts`,
  `textGeneration/TextGenerators.ts`, `sourceControl/sourceControlHostSecrets.ts`,
  `sourceControl/ServerSourceControlHost.ts` and `device/`.
- `@t3tools/ssh` and `@t3tools/tailscale`: t3's devices (`device/`) and the
  managed policy's limits (`policy/managedLimits.ts`).
- Issue trackers (`@t3tools/issue-tracker-*`) and t3's workflows: no longer
  imported (their files went with `layerProduction`).
- `cli/sshHelper.ts` (t3's `__ssh-helper` command) is reached by nothing here:
  it stays because `@t3tools/ssh`'s launcher test runs it by path
  (`vendor/t3code/packages/ssh/src/launcherTestHarness.ts`), and goes with
  `ssh`.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- a source file imports, among packages, only what it builds on
  (`@consola/harness-core`, `@consola/conversation`, `effect`,
  `@effect/platform-node`, `@effect/platform-node-shared`), its libraries
  (`@ff-labs/fff-node`, `character-entities`, `character-entities-legacy`,
  `ffi-rs`), Node's builtins by their `node:` names, and the parts left behind
  (above); never a `@consola/harness-*` package but harness-core, the Claude
  Agent SDK or the Cursor SDK, and never test code;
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
  no SDK and nothing off those lists.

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
names drivers the host does not register (`policy/managedProviders.test.ts`).

The toolchain is t3's, as the harnesses': Effect 4, Vite+ for tests and
`effect-tsgo` for types, over the vendored `tsconfig.base.json` with a copy of
t3's Effect rules (`tsconfig.effect.json`); `vite.config.ts` keeps t3's test
settings and its setup files (`src/testing/`).

```bash
pnpm --filter @consola/orchestration test        # vp test run
pnpm --filter @consola/orchestration typecheck   # effect-tsgo tsrs --noEmit
```

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`) and `pnpm test` runs it. Since 42.52 (CON-220),
Biome, Oxlint and CodeQL read it like Consola's own code (`biome.jsonc`,
`oxlint.config.mts`, `.github/workflows/codeql.yml`); the rules t3's code has a
backlog of warn in the forks alone, each with its Linear issue beside it
(`oxlint.config.mts`, `FORKS`). 42.51 (CON-219) gave t3's names in it Consola's
(identifiers, messages, metrics, temporary folders' prefixes, the variables the
harnesses and it share). What keeps t3's name keeps it for a reason (root
`AGENTS.md`, "Vendored t3code"): `_t3/` option ids, the MCP server `t3-code` and its
tools, `t3.json`, `refs/t3/` checkpoints, the variables the copy reads too
(`T3CODE_HOME`, `T3CODE_FEATURE_FLAGS`, …), and t3's own product areas, which the
plan leaves behind (`cloud/`, `cli/`, `device/`, `desktopUpdate/`, `telemetry/`,
`serviceLauncher.ts`).
