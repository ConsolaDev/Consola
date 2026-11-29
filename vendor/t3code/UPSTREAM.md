# t3code, vendored

This folder holds packages copied from t3code, unchanged except where listed
under "Local changes". They keep t3's names, layout and toolchain (Effect 4,
`effect-tsgo`, Vite+). It also holds the files Consola lifted out of t3's
server, at t3's own `apps/server` path, and the thin packages that re-export
them (see "Lifted by Consola").

- Upstream: https://github.com/pingdotgg/t3code
- Commit: `c1bc3845db54a5d0c13ce1283fad589e087898ca` (`c1bc3845`, 2026-11-28)
- Copied: 2026-11-28. The copy before it was `d51d8c47` (2026-11-21), copied
  2026-11-22; t3 made 1,891 commits between the two.
- Licence: MIT. `LICENSE` is t3's, verbatim ("Copyright (c) 2026 T3 Tools Inc.").
  Every copied package is MIT; t3 leaves the `license` field unset, so each
  copied `package.json` gains `"license": "MIT"` (below).

## This is the last copy

`c1bc3845` is the last commit of t3 copied here. Nothing re-syncs with t3
again. From the next issue of project 42 ("The t3 fork: Consola's own agent
packages") on, the port forks each package out of this folder into Consola's
own, and edits copied files as it forks them. Those edits are no longer
recorded here file by file: the fork's own commits and its packages say what
changed. Until then, and until 42.56 (CON-224) removes them for good, the
rules below still hold for what is still in this folder and in
`packages/agent-ui/src/t3`.

t3 stays readable MIT code. A fix there can still be copied by hand, with
attribution, when it is worth it; that is a change like any other, not a
re-sync.

## Forked out of this folder

What the port has moved out of the copy, and where it went. The counts and
lists below ("Copied packages", "Lifted by Consola", "The chat view") are the
copy's at `c1bc3845`; this section is what has left it since.

### The wire: `@consola/conversation` (42.2, CON-170)

`packages/conversation` (`packages/conversation/AGENTS.md`) holds the thread's
wire, out of `contracts` and `shared`. Every importer in this folder and in
`packages/agent-ui/src/t3` imports those names from `@consola/conversation`
(the package) or `@consola/conversation/<helper>` (an entry point), and every
package here that does depends on it (`"@consola/conversation":
"workspace:*"`).

- Gone from `packages/contracts/src`, moved whole (`git mv`):
  `assistantCitations.ts`, `baseSchemas.ts`, `chatAttachment.ts`,
  `checkpointDiff.ts`, `composerContext.ts`, `mcpApps.ts`, `modelSelection.ts`,
  `orchestrationDispatch.ts`, `orchestrationProject.ts`, `orchestrationV2.ts`,
  `orchestrationV2IdTable.ts`, `threadPullRequest.ts`, `threadSearch.ts`,
  `threadTags.ts`, `threadTitle.ts`, with the tests of seven of them
  (`baseSchemas`, `chatAttachment`, `composerContext`, `modelSelection`,
  `orchestrationV2`, `orchestrationV2IdTable`, `threadPullRequest`).
  `src/index.ts` no longer exports them.
- Split, the part the wire names moved and the rest kept here:
  `agentFeedback.ts`, `auth.ts`, `environment.ts`, `guestShare.ts`,
  `issue.ts`, `model.ts`, `project.ts`, `providerInstance.ts`,
  `providerPolicy.ts`, `providerRuntime.ts`, `pullRequest.ts`,
  `sourceControl.ts`, and `rpc.ts` (the thread's methods, as
  `WsThreadRpcGroup`, which `WsRpcGroup` merges; `MCP_APPS_WS_METHODS`, which
  `WS_METHODS` spreads; `RpcScopeAuthorization`). What stayed imports what
  moved from `@consola/conversation`, and so does every other file of
  `contracts` that read a moved name.
- Gone from `packages/shared/src`, moved whole, and from its `exports`:
  `mcpApp.ts`, `socketFrameParts.ts`, `orchestrationV2BoundedSnapshot.ts`,
  `orchestrationV2DedupedBodies.ts`, `orchestrationV2ThreadError.ts`,
  `orchestrationV2ManualContinuation.ts`, `orchestrationV2Timeline.ts`, with
  their tests; `mcpApp.test.ts`'s `mcpAppFromToolItem` cases, which test
  `toolOutput.ts`, stayed as `src/toolOutput.mcpApp.test.ts`.

`delimitedPreview.ts` and `orchestrationV2PendingBackgroundWork.ts` stayed in
`shared`: the first is a view's (a CSV attachment's preview, read only by
`agent-ui`'s copy of t3's chat), and the second reads t3's MCP tool
presentation (`t3McpToolPresentation.ts`) to name background work. The harness
parts of `contracts` went to `@consola/harness-core` (below), and what is left of
`contracts` and `shared` is 42.54's (CON-222).

### What every harness builds on: `@consola/harness-core` (42.3, CON-171)

`packages/harness-core` (`packages/harness-core/AGENTS.md`) holds
`provider-core`, the harness parts of `contracts` and the helpers of `shared` a
harness imports. Every importer in this folder and in
`packages/agent-ui/src/t3` imports those names from `@consola/harness-core` (the
contract side) or `@consola/harness-core/<entry>` (`client`, `modelShortName`,
`server/<file>`), and every package here that does depends on it
(`"@consola/harness-core": "workspace:*"`, in place of
`"@t3tools/provider-core"`).

- Gone: `packages/provider-core`, moved whole (`git mv`) to
  `packages/harness-core/src`.
- Gone from `packages/contracts/src`, moved whole: `acpRegistry.ts`,
  `model.ts`, `providerInstance.ts`, `providerPolicy.ts`, `providerRuntime.ts`,
  `providerSetup.ts`, `providerUsageLimits.ts`, `secretReference.ts`,
  `usageLimitSourceId.ts`, with the tests of three (`acpRegistry`,
  `providerInstance`, `providerSetup`). `src/index.ts` no longer exports them.
- Split, the part a harness names moved and the rest kept here: `settings.ts`,
  `server.ts` (its provider snapshot shapes, `serverProvider.ts` there),
  `usage.ts`, `background.ts`, `git.ts`, `provider.ts`,
  `pullRequestReviewGuide.ts`, `resourceTelemetry.ts` and
  `settingsSecretValue.ts`. What stayed imports what moved from
  `@consola/harness-core`. `ServerSettings` takes eight of its fields from
  `ProviderHostSettings` there, the part of the server's settings a harness
  reads through `ProviderHost`, which now names it rather than `ServerSettings`.
- Gone from `packages/shared/src`, moved whole, and from its `exports`: the
  helpers more than one harness imports (or a harness and the orchestration),
  with what they reach, into `src/shared/` when they do no I/O and
  `src/server/` otherwise (`packages/harness-core/AGENTS.md`, "Where each file
  came from", lists them): `model.ts`, `toolOutput.ts`, `toolActivity.ts`,
  `schemaJson.ts`, `cliRelease.ts`, `KeyedLock.ts`, `Struct.ts`, `Array.ts`,
  `hostClassification.ts`, `mediaPreview.ts`, `video.ts`, `grepOutput.ts`,
  `windowsSystem.ts`, `semver.ts`, `cliArgs.ts`, `oauthCallback.ts`,
  `t3McpToolPresentation.ts`, `backgroundActivitySettings.ts`,
  `appImageRuntimeEnv.ts`, `relaySigning.ts`, `HostProcess.ts`, `shell.ts`,
  `AgentScope.ts`, `nodeRuntime.ts`, `atomicWrite.ts`, `symlink.ts`,
  `nodeSqliteClient.ts`, `envTrampoline.ts`, `Net.ts` and `PtyAdapter.ts`,
  with their tests; `shell.test.ts`'s case that decodes a desktop telemetry
  message stayed as `src/shellEnvironmentMessage.test.ts`. Their Effect keys
  start with `@consola/harness-core/`.
- Split, the part a harness or `provider-core` reads moved into `src/shared/`:
  `assistantCitations.ts`, `composerContextReferences.ts`,
  `composerInlineTokens.ts`, `git.ts`, `htmlRender.ts`, `image.ts`,
  `observability.ts`, `orchestrationV2PendingBackgroundWork.ts`, `path.ts`,
  `usageLimits.ts`. What both halves read (the citation link format, the skill
  mention pattern, the routine span attribute) is defined there and imported
  here.
- `shared/src/testing/` stays whole; `harness-core` has copies of the setup
  files t3's root test config ran for `provider-core`, and of `symlinks.ts`.

### The protocol clients: `@consola/acp-protocol` and `@consola/codex-protocol` (42.5, CON-173)

Two packages left this folder whole, as Consola's own, each MIT with t3's
`LICENSE`:

| Was here as | Is now |
|---|---|
| `effect-acp` (`packages/effect-acp`, 23 files) | `@consola/acp-protocol` (`packages/acp-protocol` in Consola's tree), regenerated from the Agent Client Protocol's releases |
| `effect-codex-app-server` (`packages/effect-codex-app-server`, 21 files) | `@consola/codex-protocol` (`packages/codex-protocol`), regenerated from Codex's app-server protocol at a Codex release |

Every importer here imports them by their new names, with a `workspace:*`
dependency. That rename is the one edit this fork made to what stays here: a
copied or lifted file that imported either package differs from `c1bc3845` in
those import lines (a `package.json`, in that dependency), and in nothing else.

A fork is a workspace package under `packages/`, so CI checks it in its own
`package` job (its typecheck, tests and `generate:check`), not in the
`vendor` job below; a change to it still runs the `vendor` job too, for the
packages here that import it.

### What harness tests run against: `@consola/harness-testing` (42.6, CON-174)

`provider-testing` left this folder whole (`git mv`, its six files:
`fakeCli.ts`, `replayGate.ts`, `replayTranscript.ts`, `replayWorkspace.ts` with
its test, `TestProviderHost.ts`) for `packages/harness-testing`
(`@consola/harness-testing`, `packages/harness-testing/AGENTS.md`), MIT with
t3's `LICENSE`. Every importer here imports it as
`@consola/harness-testing/<entry>` and lists it in `devDependencies`
(`"@consola/harness-testing": "workspace:*"`, in place of
`"@t3tools/provider-testing"`): the tests of `provider-acp-registry`,
`provider-cursor`, `provider-fx`, `provider-grok`, `provider-kiro`,
`provider-muse`, `provider-opencode` and `provider-pi` (of which the four ACP
ones, `provider-opencode` and `provider-pi` have left since, below, and kept
it), and the lifted server's test kits and tests (`ClaudeAdapterV2.testkit.ts`,
`CodexAdapterV2.testkit.ts`, `orchestration-v2/testkit/`,
`textGeneration/CodexTextGeneration.test.ts`). That rename, in those import
lines and that dependency, is the one edit this fork made to what stays here.

- It imports `@consola/harness-core` and `@consola/conversation` alone among
  workspace packages: `TestProviderHost` holds harness-core's
  `ProviderHostSettings` (`DEFAULT_PROVIDER_HOST_SETTINGS` by default), not
  `contracts`' `ServerSettings`, which still satisfies it, so the tests here
  that hand it `DEFAULT_SERVER_SETTINGS` are unchanged; and `replayWorkspace.ts`
  reads a copy of `shared`'s `testing/gitRepositoryEnv.ts`, which `shared` keeps.
- That copy, and one of `shared`'s `testing/symlinks.ts`, are entry points of
  their own (`@consola/harness-testing/gitRepositoryEnv`, `/symlinks`): a test
  forked out of this folder takes them from there, while what stays here reads
  `shared`'s.
- It is for tests only: no package lists it outside `devDependencies`
  (`.github/scripts/check-test-only-packages.mjs`, in CI's `lint` job).
- The root `tsconfig.effect.json` and `vite.config.ts` here still name
  `packages/provider-testing` among the test kits their overrides cover, which
  matches nothing now; the package's own copy of `tsconfig.effect.json` names
  its files (`src/**/*`) in that place.

### The shared ACP adapter: `@consola/harness-acp` (42.7, CON-175)

`provider-acp` left this folder whole, its 21 files, for `packages/harness-acp`
(`@consola/harness-acp`, `packages/harness-acp/AGENTS.md`), MIT with t3's
`LICENSE`: `package.json` and the 19 under `src/server/` (ten source files and
nine tests) by `git mv`, so their history follows, and `tsconfig.json`
replaced by the package's own (it extends the `tsconfig.base.json` here and a
copy of `tsconfig.effect.json`). `shared`'s `mcpResponsePayloads.ts`, which
only its MCP-over-ACP bridge read, went with it (`git mv`, with its test).
Every importer here imports it as `@consola/harness-acp/server/<file>` and
depends on it (`"@consola/harness-acp": "workspace:*"`, in place of
`"@t3tools/provider-acp"`): `provider-acp-registry`, `provider-fx`,
`provider-grok` and `provider-kiro` (which have left since, below, and kept
it), and the lifted server's Antigravity files
(`orchestration-v2/Adapters/AntigravityAdapterV2.ts`,
`provider/Drivers/AntigravityDriver.ts`, `provider/AntigravityAuth.ts`,
`provider/AntigravityProvider.ts`, `provider/antigravityAuthSupport.ts`,
`provider/acp/AntigravityAcpSupport.ts`, `AntigravityChildWork.ts` and
`AntigravityProtocol.ts`, `textGeneration/AntigravityTextGeneration.ts`, which
left for `harness-antigravity` in 42.13, below), with
`mcp/delegatedTaskModes.ts`. The fork made three edits to what stays here:
that rename, in those import lines and that dependency; `shared`'s `exports`
no longer lists `./mcpResponsePayloads`; and `process/providerProcesses.ts`,
which read the session runtime's POSIX process tree reader
(`makePosixProcessTreeController`, `posixProcessIsZombie`), imports it from
`@consola/harness-core/server/posixProcessTree` instead, where it now lives
(below), and no longer imports the package.

- It imports `@consola/harness-core`, `@consola/conversation` and
  `@consola/acp-protocol` alone among workspace packages: no `contracts`, no
  `shared`.
- Its one Effect key, the session runtime's, is
  `@consola/harness-acp/server/AcpSessionRuntime` (t3's
  `@t3tools/provider-acp/server/AcpSessionRuntime`); every file here that
  reads the service imports it from there.
- The POSIX process tree reader went from its `server/AcpSessionRuntime.ts`
  to `@consola/harness-core/server/posixProcessTree` (`PosixProcessIdentity`,
  `PosixProcessTreeController`, `posixProcessIsZombie`,
  `makePosixProcessTreeController`): `providerProcesses.ts`, which Claude's
  adapter and the adapters' shared infrastructure read, uses it too, and a
  harness that is not ACP never imports `harness-acp`.
- Its tests ran under the root `vite.config.ts` here
  (`--config ../../vite.config.ts`); they now run under the package's own,
  which keeps that file's test settings.

### The ACP harnesses: `@consola/harness-grok`, `harness-kiro`, `harness-fx` and `harness-acp-registry` (42.8, CON-176)

The four providers built on the shared ACP adapter left this folder whole,
each for a package of its own, MIT with t3's `LICENSE`: every file by
`git mv`, so its history follows, but `tsconfig.json`, which each package's
own replaced (it extends the `tsconfig.base.json` here and a copy of
`tsconfig.effect.json`).

| Was here as | Files | Is now |
|---|---|---|
| `provider-grok` | 23: 14 source files, six tests and a fake agent (`src/server/testFixtures/`) | `@consola/harness-grok` (`packages/harness-grok`) |
| `provider-kiro` | 11: eight source files and a test | `@consola/harness-kiro` (`packages/harness-kiro`) |
| `provider-fx` | 18: ten source files and six tests | `@consola/harness-fx` (`packages/harness-fx`) |
| `provider-acp-registry` | 33: 21 source files, eight tests and two fake installers (`src/server/testing/`) | `@consola/harness-acp-registry` (`packages/harness-acp-registry`) |

(Each count takes in its `package.json` and `tsconfig.json`; each package's
`AGENTS.md` says what it holds.) Every importer here imports them as
`@consola/harness-<name>/<entry>` and depends on them
(`"@consola/harness-<name>": "workspace:*"`, in place of
`"@t3tools/provider-<name>"`): `client-runtime` (`src/providerClients.ts`, the
four `client` entries) and the lifted server (`policy/managedProviders.ts`,
`provider/ProviderInstanceRegistryHydration.ts`, `provider/builtInDrivers.ts`,
`settingsSecrets.ts`, `terminal/Manager.ts`, `usage/cliproxyApi.ts`). That
rename, in those import lines and those dependencies, is the one edit this
fork made to what stays here.

- Each imports `@consola/harness-core`, `@consola/conversation`,
  `@consola/acp-protocol` and `@consola/harness-acp` alone among workspace
  packages. The ACP registry's last reach into `contracts`
  (`learnedModelOptions.ts`'s `ServerSettings`, two tests'
  `DEFAULT_SERVER_SETTINGS`) is harness-core's `ProviderHostSettings` and
  `DEFAULT_PROVIDER_HOST_SETTINGS` now, and `@consola/acp-protocol`, which
  their sources import, is a dependency of each (the copy listed it among the
  devDependencies).
- The ACP registry's two Effect keys start with
  `@consola/harness-acp-registry/server/` (t3's
  `@t3tools/provider-acp-registry/server/`); the other three declare none.
- Grok's `server/acpSupport.ts` drops an `Effect.provide(NodeServices.layer)`
  that changed nothing (it read a `Context.Reference` that layer does not
  provide), so no source of the four imports `@effect/platform-node`.
- Their tests ran under the root `vite.config.ts` here
  (`--config ../../vite.config.ts`); each now runs under its package's own,
  which keeps that file's test settings.
- `@consola/host` registers the ACP registry, by its new name; Grok, Kiro and
  FX it does not register, as before.

### Two harnesses: `@consola/harness-opencode` and `@consola/harness-pi` (42.9, CON-177)

`provider-opencode` (44 files) and `provider-pi` (24 files) left this folder
whole (`git mv`) for `packages/harness-opencode` (`@consola/harness-opencode`)
and `packages/harness-pi` (`@consola/harness-pi`), each MIT with t3's
`LICENSE` (`packages/harness-opencode/AGENTS.md`,
`packages/harness-pi/AGENTS.md`). Every importer here imports them by their
new names, with a `workspace:*` dependency in place of
`"@t3tools/provider-opencode"` and `"@t3tools/provider-pi"`: the lifted server
(`apps/server`: `provider/builtInDrivers.ts`, `policy/managedProviders.ts`,
`settingsSecrets.ts`, `project/AgentSessionScanner.ts`) and `client-runtime`
(`src/providerClients.ts`), and through `client-runtime` `agent-ui`'s copy of
t3's chat, which names neither itself. That rename, in those import lines and
those dependencies, is the one edit this fork made to what stays here.

- Neither imports a `@t3tools` package. Their sources named none already; the
  three tests that took `contracts`' `DEFAULT_SERVER_SETTINGS` (OpenCode's
  `driver.test.ts` and `usage.test.ts`, Pi's `driver.test.ts`) take
  harness-core's `DEFAULT_PROVIDER_HOST_SETTINGS`, and Pi's `adapter.test.ts`,
  which read `client-runtime`'s `work-log/itemDetail.ts` by a relative path
  into this folder (`turnItemOutputText`), reads a copy of that function's
  `dynamic_tool` case beside it (`turnItemOutputText.testkit.ts`), which
  `client-runtime` keeps. Since 42.24 (below) it reads that case from
  `@consola/harness-core/shared/toolOutputText` instead, and the copy is gone.
- OpenCode's Effect keys start with `@consola/harness-opencode/` (t3's with
  `@t3tools/provider-opencode/`); Pi declares none.
- OpenCode's driver is t3's byte for byte, so its OpenCode Go read stays
  behind usage access ("Local changes", below).
- The `@opencode/client`, `@opencode/protocol` and `@opencode/schema`
  `>effect` overrides in `pnpm-workspace.yaml` ("Consola's side", below) are
  for OpenCode 2's SDKs, which `@consola/harness-opencode` installs now; they
  name the SDKs, not the package, so they apply unchanged.

### Two more harnesses: `@consola/harness-muse` and `@consola/harness-cursor` (42.10, CON-178)

Two provider packages left this folder whole (`git mv`), each MIT with t3's
`LICENSE`, under its own `AGENTS.md`:

| Was here as | Is now |
|---|---|
| `@t3tools/provider-muse` (`packages/provider-muse`, 29 files) | `@consola/harness-muse` (`packages/harness-muse` in Consola's tree), Muse Code's harness over the Muse SDK (MIT) |
| `@t3tools/provider-cursor` (`packages/provider-cursor`, 46 files) | `@consola/harness-cursor` (`packages/harness-cursor`), Cursor's harness over the Cursor SDK (closed source) |

Each kept its entry points, and its `tsconfig.json` became Consola's (the
package's own copy of `tsconfig.effect.json`, as harness-core has). Every
importer here imports them by their new names, with a `workspace:*`
dependency in place of `"@t3tools/provider-muse"` and
`"@t3tools/provider-cursor"`: the lifted server (`t3`:
`provider/builtInDrivers.ts`,
`provider/ProviderOrchestrationAdapterInfrastructure.ts`,
`policy/managedProviders.ts`, `settingsSecrets.ts`) and `client-runtime`
(`providerClients.ts`). Their import lines and that dependency are the only
change there. Where the sections below name `@t3tools/provider-cursor/…` (the
walks of what reaches `@cursor/sdk`, at `c1bc3845`), the same modules are now
`@consola/harness-cursor/…`, and the host's bundle stubs them under that name.

Each took the helper of `shared` only it used, so neither imports `shared` or
`contracts`:

- Muse took `formatDuration` from `shared`'s `src/orchestrationTiming.ts`, with
  its test cases (`packages/harness-muse/src/server/formatDuration.ts`).
  `orchestrationTiming.ts` and its test keep `deriveSubagentElapsedMs`, which
  t3's views read, until 42.54 (CON-222).
- Cursor took `CURSOR_USAGE_WINDOWS` from `shared`'s `src/usageLimits.ts`, onto
  its client side (`packages/harness-cursor/src/usageWindows.ts`, exported by
  `@consola/harness-cursor/client`). `usageLimits.ts`' views of Cursor's
  windows import it from there, so `shared` depends on
  `@consola/harness-cursor` (`"workspace:*"`).
- Muse's `driver.test.ts` hands its test host harness-core's
  `DEFAULT_PROVIDER_HOST_SETTINGS`, not `contracts`' `DEFAULT_SERVER_SETTINGS`,
  and Cursor's tests take `symlinksSupported` from
  `@consola/harness-testing/symlinks`, not `shared`'s `testing/symlinks`.

The patches t3 carried for their SDKs, `@muse-code__sdk@1.4.6.patch` and
`@cursor__sdk@1.5.2.patch` (`patches/`, "Consola's side"), are named in
`pnpm-workspace.yaml` by package and version, so they apply to the forks'
installs unchanged.

### Claude as a harness: `@consola/harness-claude` (42.11, CON-179)

Claude left the lifted server for `packages/harness-claude` (`@consola/harness-claude`,
`packages/harness-claude/AGENTS.md`), MIT with t3's `LICENSE`, and the entry package that
re-exported it, `packages/provider-claude` (its six files), is gone. Every Claude file of
`apps/server/src` moved whole (`git mv`) into its `src/server/`, 43 of them:
`orchestration-v2/Adapters/` (`ClaudeAdapterV2.ts` with its test and test kit,
`ClaudeAgentSdkQueryRunner.test.ts`, `ClaudeTaskOutputTail`, `claudeWorkflowProgress`),
`orchestration-v2/` (`unknownField.ts`, `workflowAgentAnswers.ts`, `workflowAgentTranscript.ts`,
`workflowFileRead.ts`, which only Claude read), `provider/Claude*` and `provider/claude*`,
`provider/Drivers/Claude*` and `claudeUsage.ts`, `claude-history-worker.ts`,
`claudeHistoryWorker.ts`, `claudeModelOptions.ts`, `textGeneration/ClaudeTextGeneration.ts` and
`process/SpawnWorker.ts` (only Claude spawns through it), with their tests. `shared`'s
`claudeCompaction.ts` went too, to its `client` entry, and left `shared`'s `exports`.

- **What the server shares with Claude went to `@consola/harness-core`**, one copy for every
  harness and the server (`packages/harness-core/AGENTS.md`, "From t3's server"): whole,
  `provider/ProviderInstallationGate.ts`, `processRunner.ts`, `provider/resetCreditCoordinator.ts`,
  `orchestration-v2/Adapters/ProviderTextDeltaCoalescer.ts` and `provider/model-manifest.json`
  (5 files); the part Claude read of `process/providerProcesses.ts` (the `ProviderProcesses`
  reference), `provider/EventNdjsonLogger.ts` (what an event log keeps), `provider/ModelManifest.ts`
  (the catalogs' schemas, `resolveProviderCatalog`, the bundled manifest) and
  `provider/CodexMcpElicitation.ts` (`toMcpElicitationResponse`), each of which imports or
  re-exports it from there; and `contracts`' `IdleCompactionMode`, `LegacyCompactIdleThreads`,
  `globalIdleCompaction` and `resolveIdleCompaction`, with the two settings `ServerSettings` now
  takes from `ProviderHostSettings` (`compactIdleThreads`, `idleCompaction`). Every importer
  here (the server's, `shared`'s, `client-runtime`'s, `contracts`' own test) imports them from
  `@consola/harness-core`, and `PortScanner.ts` takes `AGENT_THREAD_ENV` from its `ProviderHost`.
- **Where Claude reached into the server, it asks the host's port.** `ProviderHost` gained
  `snapshotMcpApp`, `processIdentities` and `AGENT_THREAD_ENV`, and `ProviderHostLive.ts` fills
  the first two (from `mcpApps/McpAppSnapshot.ts` and the native telemetry client); Claude reads
  the port for its folders, settings, attachments, MCP app saves and agent tracking, in place of
  `config.ts`, `serverSettings.ts`, `attachmentStore.ts`, `DocumentText.ts`,
  `McpAppSnapshot.ts`, `PortScanner.ts` and `NativeTelemetryClient.ts`.
- **What stays here names Claude by its package.** `provider/builtInDrivers.ts`,
  `ProviderOrchestrationAdapterInfrastructure.ts`, `orchestration-v2/ProviderTurnStartService.ts`,
  `provider/ModelManifest.ts` (Claude's adapter check), `usage/UsageLimitSources.ts`,
  `usage/cliproxyApi.ts` and `terminal/Manager.ts` import `@consola/harness-claude/server`, the
  Claude fixtures' `input.ts` files `@consola/harness-claude/testing`; `t3`'s manifest names
  `@consola/harness-claude` in place of the Claude Agent SDK, which no file left here imports.
  The orchestration (42.14, CON-182) cuts those imports.
- **The orchestrator's tests of Claude stay**, for the orchestration: the 35 replay scenarios
  (`orchestration-v2/testkit/ClaudeReplayFixtures.integration.test.ts`, with every
  `fixtures/*/claude_*` file), now over `orchestration-v2/testkit/ClaudeOrchestratorReplayHarness.ts`,
  Consola's, which puts `@consola/harness-claude/testing`'s replay adapter in a provider registry
  on a host with this server's attachment store (what t3's test kit did inside Claude's), and
  `orchestration-v2/testkit/ClaudeOrchestration.integration.test.ts`, Consola's, the two cases of
  `ClaudeAdapterV2.test.ts` that need the server (the read-only allowlist against its MCP
  toolkits, a todo list projected from task-tool frames).
- So 48 of the lifted files have left `apps/server` (43 for harness-claude, 5 for harness-core,
  two of which, the coalescer and the reset coordinator, Codex's fork moved too), and the two
  files of Consola's above joined them. Claude's fork landed last of the harnesses so far: with
  Antigravity's and Codex's gone too (below), the lifted tree holds 793 files under `src/`
  (`git ls-files`), 787 lifted ones and six new (Codex's four and these two). One entry package
  remains, `server-orchestration`. The 18 copied packages of the 31 still here hold 1,073 files.
  `t3`'s test run is 21 files (15 of Claude's 16 test files left, one joined).
- `client-runtime`'s `providerClients.ts` takes Claude's entry from `@consola/harness-claude/client`
  (`claudeClient`), and its `state/contextWindow.ts`, like `agent-ui`'s
  `MessagesTimeline.logic.ts`, takes the compaction words from there.
### Antigravity's harness: `@consola/harness-antigravity` (42.13, CON-181)

The lifted server's twenty Antigravity files left `apps/server/src` whole
(`git mv`) for `packages/harness-antigravity/src/server`
(`@consola/harness-antigravity`, `packages/harness-antigravity/AGENTS.md`), MIT
with t3's `LICENSE`, in one folder: `orchestration-v2/Adapters/AntigravityAdapterV2.ts`;
`provider/AntigravityAuth.ts`, `AntigravityInstallation.ts`, `AntigravityProvider.ts`,
`antigravityAuthSupport.ts`, `antigravityCallback.ts` and `antigravityCliRelease.ts`;
`provider/Drivers/AntigravityDriver.ts`, `AntigravitySkills.ts`, `AntigravityUsage.ts`
and `antigravityUsageReader.ts`; the eight of `provider/acp/` (`AntigravityAcpSupport.ts`,
`AntigravityChildWork.ts`, `AntigravityClientFiles.ts`, `AntigravityEditLocation.ts`,
`AntigravityProfilePaths.ts`, `AntigravityProtocol.ts`, `AntigravitySessionFiles.ts`,
`AntigravityTurnOutcome.ts`), which leaves that folder empty; and
`textGeneration/AntigravityTextGeneration.ts`. t3's tests of them, which no lift
copied, came from t3 at `c1bc3845` into the package, with the mock ACP agent they
run (`scripts/acp-mock-agent.ts`), not into this folder. What else changed here:

- `mcp/McpToolExposure.ts` is gone: it was lifted only because
  `AntigravityAcpSupport.ts` read its two tool names (`TOOL_SEARCH`,
  `TOOL_CALL`), which are now `@consola/harness-core/server/mcpSession`'s. The
  lifted tree loses 21 files in all: 891 were left under `src/`, `scripts/` and
  `schema/` (`git ls-files`), before Claude's and Codex's left too.
- `provider/builtInDrivers.ts` imports `AntigravityDriver` from
  `@consola/harness-antigravity/server`; `policy/managedProviders.ts` and
  `settingsSecrets.ts` import `AntigravitySettings` from
  `@consola/harness-antigravity/settings`, which left `harness-core`'s
  `settings.ts` for the package; and `packages/client-runtime/src/providerClients.ts`
  lists `antigravityClient` from `@consola/harness-antigravity/client` in place
  of its inline Antigravity entry. The server's and `client-runtime`'s
  `package.json` depend on it (`"@consola/harness-antigravity": "workspace:*"`).
- `provider/providerCompatibility.ts` re-exports `brokenRuntimeError`, which
  moved to `@consola/harness-core/server/compatibility` (the adapter registry
  still imports it from here, and Codex's adapter did until it left, below),
  and drops the imports only it used.

The package imports `@consola/harness-acp`, `@consola/acp-protocol`,
`@consola/harness-core` and `@consola/conversation` alone among workspace
packages. Its two Effect keys are `@consola/harness-antigravity/server/AntigravityInstallation`
and `.../AntigravityUsage` (t3's `t3/provider/AntigravityInstallation` and
`t3/provider/Drivers/AntigravityUsage`). No host registers it.

### The Codex harness: `@consola/harness-codex` (42.12, CON-180)

Codex left t3's lifted server for `packages/harness-codex`
(`@consola/harness-codex`, `packages/harness-codex/AGENTS.md`), MIT with t3's
`LICENSE`, and `provider-codex`, the thin entry package that re-exported it, is
gone (its six files). Every importer imports it by its new name, with a
`workspace:*` dependency: t3's server (`apps/server/package.json`),
`client-runtime` (`providerClients.ts` lists `codexClient` from
`@consola/harness-codex/client` in place of its unnamed Codex entry) and the
host.

- Gone from `apps/server/src`, moved whole (`git mv`) and flattened into
  `packages/harness-codex/src/server/`: every file of the Codex lift but the
  orchestration's (below), 50 in all: `codexModelOptions.ts`;
  `orchestration-v2/Adapters/CodexAdapterV2.ts` and its test and test kit;
  `provider/Codex*.ts` (`CodexMcpElicitation.ts` less the answer, below), `provider/codex*.ts`,
  `provider/Drivers/Codex*.ts` and `codexUsage.ts`, with their tests;
  `provider/managedRelease.ts`, which only Codex's installation reads;
  `textGeneration/CodexTextGeneration.ts` and its test;
  `usage/CodexUsageHistory.ts`; and `testUtils/processProbe.ts` (to
  `src/testing/`), which only Codex's test read. Deleted, as nothing read
  them: `provider/testFixtures/codexCollabMockPeer.mjs`, `.sh` and
  `codexMultiAgentWire.json`.
- Gone from `packages/shared/src`, moved whole, and from its `exports`:
  `codexAuthHandoff.ts` and `providerAuthReturnUrl.ts`, with their tests; and
  deleted, `codexAuthCallback.ts` (the desktop's loopback helper, which nothing
  imported). `generatedImageMarkdown.ts` stayed: it reads the
  chat's Markdown pipeline, so the adapter asks the host for it
  (`ProviderHost.appendGeneratedImageEmbeds`, which `ProviderHostLive.ts` fills
  from it).
- Gone to `@consola/harness-core`, which Claude's harness reads too: moved whole
  from `apps/server/src`, `orchestration-v2/Adapters/ProviderTextDeltaCoalescer.ts`,
  `provider/resetCreditCoordinator.ts` and `provider/ProviderCredentialStore.ts`;
  split, the part a harness names moved and the rest kept (here, or with Codex),
  re-exporting it: `auth/ServerSecretStore.ts` (the store's contract and
  errors), `environment/ServerEnvironment.ts` (`ServerEnvironmentIdentity`),
  `provider/EventNdjsonLogger.ts` (which events a log keeps and how large one
  record may be, as `server/providerEventLogging.ts`),
  `provider/CodexMcpElicitation.ts` (the answer to an MCP elicitation, as
  `shared/mcpElicitation.ts`) and `preview/PortScanner.ts` (`AGENT_THREAD_ENV`,
  `AgentCommandStopWatcher`, now in harness-core's `ProviderHost.ts`); from
  `packages/shared/src/preview.ts`, `isLoopbackHost` and `LOOPBACK_HOSTS`.
  Codex's adapter takes `brokenRuntimeError` from
  `@consola/harness-core/server/compatibility`, where Antigravity's fork moved
  it (above).
  `ProviderHost` gains what the adapter took from the server
  (`snapshotMcpApp` and `discardMcpApp`, `watchAgentCommandStops`,
  `appendGeneratedImageEmbeds`, `webAppUrl`), which `provider/ProviderHostLive.ts`
  fills, and harness-core a narrow analytics port (`ProviderAnalytics`). Where
  Claude's fork (42.11, CON-179) needs the same piece, the two take one copy,
  under the same names.
- Left here, as the orchestration's (42.14, CON-182): the Codex replay fixtures
  (each scenario's `codex_transcript.ndjson` and `codex_output.ts`, beside the
  other drivers', and `fixtures/index.ts`), with
  `orchestration-v2/testkit/CodexReplayFixtures.integration.test.ts`, which
  runs them through the orchestrator, and the Codex usage migration
  (`persistence/Migrations/065_CodexUsageNativeTurnIndex.ts`). New here, for
  the same reason: `orchestration-v2/testkit/CodexOrchestratorReplayHarness.ts`
  (the orchestration's replay of Codex, over the harness's `./testing`, where
  `CodexAdapterV2.testkit.ts` built it), `CodexReplayRuns.integration.test.ts`
  beside it (the four cases of the adapter's tests that run the orchestrator),
  `textGeneration/TextGeneration.test.ts` (the routing cases of Codex's text
  generation test, which test t3's text generation service) and
  `provider/ModelManifest.test.ts` (the case of Codex's installation test that
  tested the manifest's fallback to its bundled policy, which is the server's:
  `ModelManifest.providerCompatibility`).
- Repointed, in their import lines only: `provider/builtInDrivers.ts`,
  `provider/ProviderOrchestrationAdapterInfrastructure.ts`,
  `orchestration-v2/ProviderTurnStartService.ts`, `project/AgentSessionScanner.ts`,
  `terminal/Manager.ts` and `usage/cliproxyApi.ts` (to
  `@consola/harness-codex/server`), Claude's `ClaudeAdapterV2.ts` and
  `ClaudeDriver.ts` (to harness-core's coalescer, elicitation and reset
  coordinator), and the orchestration's tests that name Codex's capabilities
  (`ProjectionRecovery`, `ProjectionStore`, `ProviderSessionManager`).

So, with Antigravity's 21 gone too (above), the lifted tree held 837 files
under `src/` (910 at the last copy): 833 lifted ones and the four new files
above. Of the 31 copied packages, the 18 still here (Muse's and Cursor's gone
too, above) held 1,074 files now that Codex's have left `shared` too. Claude's
fork (42.11, above) landed after it; its section gives the counts since.

### The orchestration: `@consola/orchestration` (42.14, CON-182)

What was left of t3's lifted server once Claude, Codex and Antigravity had left it is
`packages/orchestration` (`@consola/orchestration`, `packages/orchestration/AGENTS.md`), MIT with
t3's `LICENSE`. The whole tree (`apps/server/src`, with `scripts/` and `schema/`) moved there
with `git mv`, at the same layout, so every relative import resolves as before, and
`server-orchestration`'s test kit entry (`src/testing.ts`) became its `./testing`. So
`vendor/t3code/apps/server` (the `t3` package, its `package.json`, `tsconfig.json` and
`vitest.config.ts`) and `packages/server-orchestration` (its manifest, test selection and three
entry files) are gone, and `pnpm-workspace.yaml` no longer lists `vendor/t3code/apps/*`. The
"Lifted by Consola" section below describes the tree as it was at the last copy.

- Every Effect key is `@consola/orchestration/…` where it was `t3/…` (the package's name keeps
  effect-tsgo's `deterministicKeys` passing), and the host, the runner's boundary test and
  agent-ui's version check name `@consola/orchestration/<path>.ts` and its `package.json` where
  they named `t3/<path>.ts` and `apps/server/package.json`. Its `version` stays t3's `0.1.13`.
- It names no harness: `provider/builtInDrivers.ts` is gone and hydration takes its drivers from
  the host; the adapter infrastructure keeps only the id allocator (which cuts the chain from
  `RunExecutionService.ts` to the Cursor SDK); and what t3's server knew of single harnesses
  (Claude's refusals before a prompt, Codex's failure codes, an ACP agent's failed session
  reload, Claude's manifest metadata, each harness's settings form, a terminal's harness
  variables) comes through ports the host fills. `src/boundary.test.ts` walks every chain.
- Gone with it: `runtimeLayer.ts`'s `layerProduction` (t3's server composition) and every file
  only it reached, agent MCP sign-in (`mcpApps/McpSignIn.ts`, left behind by 42.50, CON-218),
  the MCP toolkits no host serves, the usage hub (`usage/UsageLimitSources.ts`,
  `cliproxyApi.ts`; its reset fallback stays as `usage/UsageLimitResetFallback.ts`), the dev
  replay agent (`scripts/dev-replay-agent.ts`), `process/providerProcesses.ts`, and every other
  file nothing reached from the host's imports, `./testing` and the tests.
- New: `provider/ProviderRegistry.antigravity.test.ts`, the cases of t3's
  `AntigravityProvider.test.ts` (at `c1bc3845`) that merge Antigravity's snapshots through the
  registry, over `@consola/harness-antigravity`'s new `./testing` kit; the ports
  (`orchestration-v2/ProviderTurnFailures.ts`, `provider/ProviderSettingsCatalog.ts`,
  `ModelManifest.ts`'s `ModelManifestChecks`, `terminal/Manager.ts`'s
  `TerminalProviderEnvironment`); `policy/managedProviders.test.ts` (a managed policy naming
  drivers the host does not register is applied, those parts skipped with a warning, where t3
  refused the whole file); and the package's own `vite.config.ts`, `tsconfig.json`,
  `tsconfig.effect.json`, setup files (`src/testing/`) and boundary test.

- One copied file changed: `packages/ssh/src/launcherTestHarness.ts`, whose launcher test runs
  the server's `cli/sshHelper.ts` by path, now names it at
  `../../packages/orchestration/src/cli/sshHelper.ts` (from this folder), where it moved. The
  helper stays in the orchestration only for that test (42.54 takes both).

So no lifted file is left in this folder: the package holds 726 files under `src/` (24 of them
tests) where the tree held 793. Of the 31 copied packages, the 18 still here hold 1,073 files,
as before; the three the lifted files pulled in (`ssh`, `tailscale`, `issue-tracker-jira`) stay,
though nothing imports the Jira tracker any more (42.54, CON-222).

### The headless client: `@consola/conversation-client` (42.24, CON-192)

`packages/conversation-client` (`@consola/conversation-client`, MIT with t3's
`LICENSE`, `packages/conversation-client/AGENTS.md`) is a fork of
`client-runtime`'s thread path: sign-in with a pass, reconnect, resume from
the last sequence, resend by `commandId`, the presentation helpers
(`work-log/`, the tool summaries, turn item presentation, pending user input)
and the MCP app host (`mcpApps/host.ts`). Unlike the forks above, its files
were copied, not moved: `client-runtime` stays here whole and unchanged,
because `@consola/agent-ui`'s copy of t3's web chat still uses the parts the
fork drops (device, voice input, relay, preview, workflows, zip, T3 Connect's
MCP approval, the sidebar's state), and it goes with `agent-ui` (42.55,
CON-223, then 42.54, CON-222). So no count in this file changes:
`client-runtime`'s 474 files under `src/` are all still here.

- The fork imports no `@t3tools` package: what its files read of `contracts`
  comes from `@consola/conversation` and `@consola/harness-core`, or is
  declared beside it with t3's tags and wire (`rpc/hostWire.ts`: the session's
  `subscribeServerConfig` and `server.probe`, the socket ticket); four small
  helpers of `shared` are copied (`commandOutput`, `formatTokens`, a context
  chip's display text, `orchestrationV2PendingBackgroundWork`), and gt-i18n
  gives way to an English formatter of its own (`i18n.ts`).
- One helper moved where both sides read it: the `dynamic_tool` case of
  `work-log/itemDetail.ts`' `turnItemOutputText` is
  `@consola/harness-core/shared/toolOutputText` now, which the fork's
  `itemDetail.ts` and `@consola/harness-pi`'s adapter test read, so Pi's copy
  beside its test (`turnItemOutputText.testkit.ts`, 42.9, above) is gone.
  `client-runtime`'s own `itemDetail.ts` keeps its copy until it goes.
- Its Effect keys start with `@consola/conversation-client/` (t3's with
  `@t3tools/client-runtime/`).

## Copied packages

The closure of t3's packaged libraries: the sixteen below, plus every package
they name with a `workspace:` value in `dependencies` or `devDependencies`,
followed until no new package appeared (computed in the clone at `c1bc3845`,
and again at `d51d8c47`, which gave the same set).
Each directory is copied whole, at the same path it has in t3.

Asked for:

| Package | Path |
|---|---|
| `@t3tools/contracts` | `packages/contracts` |
| `@t3tools/shared` | `packages/shared` |
| `@t3tools/provider-core` | `packages/provider-core` (forked out, above) |
| `@t3tools/client-runtime` | `packages/client-runtime` |
| `effect-acp` | `packages/effect-acp` (forked out, above) |
| `effect-codex-app-server` | `packages/effect-codex-app-server` (forked out, above) |
| `@t3tools/provider-acp` | `packages/provider-acp` (forked out, above) |
| `@t3tools/provider-acp-registry` | `packages/provider-acp-registry` (forked out, above) |
| `@t3tools/provider-opencode` | `packages/provider-opencode` (forked out, above) |
| `@t3tools/provider-pi` | `packages/provider-pi` (forked out, above) |
| `@t3tools/provider-cursor` | `packages/provider-cursor` (forked out, above) |
| `@t3tools/provider-grok` | `packages/provider-grok` (forked out, above) |
| `@t3tools/provider-kiro` | `packages/provider-kiro` (forked out, above) |
| `@t3tools/provider-fx` | `packages/provider-fx` (forked out, above) |
| `@t3tools/provider-muse` | `packages/provider-muse` (forked out, above) |
| `@t3tools/provider-testing` | `packages/provider-testing` (forked out, above) |

Pulled in by those (`workspace:` dependencies, transitively):

| Package | Path | First reached from |
|---|---|---|
| `@t3tools/issue-tracker-linear` | `packages/issue-tracker-linear` | `client-runtime` |
| `@t3tools/secret-provider-definitions` | `packages/secret-provider-definitions` | `client-runtime` |
| `@t3tools/secret-provider-core` | `packages/secret-provider-core` | `secret-provider-definitions` |
| `@t3tools/secret-provider-onepassword` | `packages/secret-provider-onepassword` | `secret-provider-definitions` |
| `@t3tools/source-control-core` | `packages/source-control-core` | `client-runtime` |
| `@t3tools/source-control-definitions` | `packages/source-control-definitions` | `client-runtime` |
| `@t3tools/source-control-azure-devops` | `packages/source-control-azure-devops` | `source-control-definitions` |
| `@t3tools/source-control-bitbucket` | `packages/source-control-bitbucket` | `source-control-definitions` |
| `@t3tools/source-control-cursor-origin` | `packages/source-control-cursor-origin` | `source-control-definitions` |
| `@t3tools/source-control-forgejo` | `packages/source-control-forgejo` | `source-control-definitions` |
| `@t3tools/source-control-gitcafe` | `packages/source-control-gitcafe` | `source-control-definitions` |
| `@t3tools/source-control-github` | `packages/source-control-github` | `source-control-definitions` |
| `@t3tools/source-control-gitlab` | `packages/source-control-gitlab` | `source-control-definitions` |
| `@t3tools/source-control-tanstack-source` | `packages/source-control-tanstack-source` | `source-control-definitions` |
| `@t3tools/source-control-testing` | `packages/source-control-testing` | `source-control-azure-devops` (devDependency) |

31 packages, 1549 files. No source file in them imports a t3 file outside this
set by a relative path. Since the forks left (above: the protocol clients, `provider-core`,
`provider-testing`, `provider-acp`, the four ACP providers, `provider-opencode`, `provider-pi`,
`provider-muse` and `provider-cursor`), 18 of them are still here, holding 1,073 files now that
the wire's and the harnesses' have left `contracts` and `shared` too (Claude's
`claudeCompaction.ts` the last, with `harness-claude`).

Pulled in by the lifted server files (`apps/server`, below), which import
them and which none of the 31 needs:

| Package | Path | First reached from (a lifted file) |
|---|---|---|
| `@t3tools/ssh` | `packages/ssh` | `src/device/SshDeviceHost.ts` |
| `@t3tools/tailscale` | `packages/tailscale` | `src/policy/managedLimits.ts` |
| `@t3tools/issue-tracker-jira` | `packages/issue-tracker-jira` | `src/issue/IssueTrackerRegistry.ts` (new at `c1bc3845`) |

Their own `workspace:` dependencies (`contracts`, `shared`, `source-control-core`)
are already here. 34 copied packages in all, 21 of them still here.

## Copied root files

At the same relative paths, so `../../vite.config.ts` and
`../../tsconfig.base.json` resolve from each package exactly as in t3:

- `LICENSE`
- `tsconfig.base.json`, `tsconfig.effect.json`
- `vite.config.ts`, the test config most packages borrow
  (`vp test run --config ../../vite.config.ts --dir .`)
- `infra/task-cache/src/remoteCache.ts` and `scripts/lib/cached-tests.ts`,
  which `vite.config.ts` imports. Both import only Node built-ins. Neither
  needs a network service when the config loads: `remoteCacheUrl` reads
  `VP_REMOTE_CACHE_URL`, `.task-cache.json` and a credentials file under
  `~/.config/t3-task-cache`, and returns nothing when they are missing, so
  `vite.config.ts` is copied unchanged. `cachedTestTasks` returns nothing
  unless `T3_CACHED_TESTS` is set.

Not copied: t3's `.task-cache.json` (the endpoint of t3's own remote task
cache; without it Vite+ caches locally only), and the rest of `infra/` and
`scripts/`. `vite.config.ts` also names `./oxlint-plugin-t3code/index.ts`,
`@shadcn/lint` and `./apps/web/src` as strings, for `vp lint` and the web
app; nothing here loads them.

## Lifted by Consola

Forked out since, whole: the lifted tree is `@consola/orchestration` ("The orchestration",
above), and the entry packages are gone. What follows is the tree as it was at `c1bc3845`.

t3 has not moved its Claude and Codex adapters out of its server yet ("Drivers
not moved yet still live in provider/Drivers"). Consola lifts the server files
they need, and gives them entry packages shaped like `provider-pi` (t3's, as it
was here before it was forked out, above). The rules:

- **Each lifted server file lives once, at its upstream path:**
  `vendor/t3code/apps/server/` mirrors t3's `apps/server/` (`src/…`,
  `scripts/…`, `schema/…`), so every relative import resolves unchanged. Each
  file is copied byte for byte from `c1bc3845`.
- When a lifted file imports another server file, that file is lifted too,
  transitively. Nothing is stubbed or rewritten to avoid a copy. Imports of
  the copied packages (`@t3tools/*`, and the forks' `@consola/*` names) stay package imports. A
  later lift (Codex, the orchestration) adds what its closure lacks to the
  same tree; files already there are not copied again. The last copy
  (`c1bc3845`) computed the tree again from every lift's seeds at once
  ("The last copy of the lifted tree", below).
- `apps/server/` is one private workspace package named `t3`, the name t3
  gives it (copied packages keep their names), with a manifest of Consola's
  (below). It exposes its source as `t3/<path under src/>`. It stays
  `private`, so it is never published, and no Consola package depends on
  npm's `t3`.
- An entry package (`packages/provider-claude`, `provider-codex`, which is
  gone since Codex was forked out (above), `server-orchestration`) holds only Consola's `package.json`, `tsconfig.json`,
  test selection (`vitest.config.ts`) and entry files, which re-export from `t3/…` under t3's names.

### `t3` (`apps/server`)

- `package.json` is Consola's: `version` `0.1.13` (t3's server version at
  `c1bc3845`; thirteen lifted files read `.version`, and nothing else, from
  this file (fourteen until Antigravity's `AntigravityAcpSupport.ts` left, 42.13), by `../package.json`, `../../package.json` or `../../../package.json`), `"license":
  "MIT"`, `"exports": { "./*": "./src/*" }`, `provider-pi`'s `typecheck` script, a
  `test` script that runs `vitest.config.ts` (below), and only the dependencies the lifted files import, each at
  the version t3's lockfile resolves for its `apps/server` importer
  (`@anthropic-ai/claude-agent-sdk` 0.3.321, `@effect/platform-node` and
  `-shared` 4.1.6, `@ff-labs/fff-node` 0.11.0, `character-entities` 2.0.2,
  `character-entities-legacy` 3.0.0, `diff` 8.0.3, `effect` 4.1.6, `ffi-rs`
  1.3.2, `proper-lockfile` 4.1.2, `stream-chain` 4.2.5, `stream-json` 3.7.0,
  `yaml` 2.9.0, `yauzl` 3.4.0; dev: `@effect/vitest` 4.1.6, `@types/node`
  24.12.4, `@types/proper-lockfile` 4.1.4, `@types/yauzl` 3.4.0, `vite-plus`
  1.8.0), plus `workspace:*` for the copied packages. `@napi-rs/keyring` left
  with the last copy: the file that imported it (`antigravityUsageLimits.ts`)
  left the closure. t3's own server manifest lists far more (`node-pty`,
  `playwright-core`, `@cursor/sdk`, …); the lifted files import none of
  them. What the copy moves in Consola's own packages is under "Resolved
  differently from t3's lockfile".
- `tsconfig.json` is t3's, byte for byte. Because the package keeps t3's
  name, the lifted files' service keys (`"t3/provider/…"`) are the ones
  effect-tsgo's `deterministicKeys` rule expects (`<package name>/<path under
  src>`), as in t3. Under another name the same tsconfig fails with 135
  `deterministicKeys` errors.
- `vitest.config.ts` is Consola's: the shared `../../vite.config.ts`. It
  had one `testNamePattern` that skipped the tests listed in `NOT_RUN_HERE`
  (one Codex case, see "The lifted server's tests"), which left with Codex
  (42.12): `@consola/harness-codex`'s `vite.config.ts` skips it now. The entry
  packages' test configs spread it.
- t3's `apps/server/vite.config.ts` is not copied: it does not load here. It
  imports `../../scripts/lib/public-config.ts`, `tagged-source-version.ts`,
  `cli-external-packages.ts` and `./src/testUtils/weightedShardSequencer.ts`,
  none of them here, and reads `engines.node` from the root `package.json`.
  Most of it is t3's executable packaging. Its test part runs the server's
  tests one file at a time (`fileParallelism: false`, against SQLite and git
  flakes under load), with two setup files and 120 s timeouts. The package's
  `test` uses the shared `../../vite.config.ts` (through `vitest.config.ts`)
  instead, as every copied package does; its setup files cover the same git and provider environment,
  and the tests pass with it.

### `@t3tools/provider-claude` (`packages/provider-claude`)

Forked out, with the Claude files it re-exported: `@consola/harness-claude` (above). What
follows is the package as it was at `c1bc3845`.

Claude's adapter, driver and replay testkit, re-exported.

| Export | Re-exports | From |
|---|---|---|
| `./server` | `ClaudeDriver`, `type ClaudeDriverEnv`; the module as `ClaudeAdapterV2` (as t3's server imports it); `CLAUDE_PROVIDER`, `createClaudeAdapterV2`, `type ClaudeAdapterV2DriverEnv` | `t3/provider/Drivers/ClaudeDriver.ts`, `t3/orchestration-v2/Adapters/ClaudeAdapterV2.ts` |
| `./settings` | `ClaudeSettings` | `@t3tools/contracts`, where t3 defines it |
| `./testing` | everything `ClaudeAdapterV2.testkit.ts` exports (`ClaudeOrchestratorReplayHarness`, `makeClaudeRestartReplayHarness`, `recordClaudeAgentSdkReplayTranscript`, the replay errors) | `t3/orchestration-v2/Adapters/ClaudeAdapterV2.testkit.ts` |

No `./client`: t3 has no Claude client module. Claude's client entry is an
unnamed object inside `@t3tools/client-runtime`'s `providerClients` registry
(`packages/client-runtime/src/providerClients.ts`), read with
`getProviderClient("claudeAgent")`; a new `defineProviderClient` here would be
code t3 does not have.

Its `test` runs the Claude tests of the lifted tree with the server's own
Vitest:
`pnpm --dir ../../apps/server exec vp test run --config ../../packages/provider-claude/vitest.config.ts --dir .`.
That config is the shared `../../vite.config.ts` with one `include`,
`src/**/{Claude,claude}*.test.ts`, a glob on the path under `apps/server/`:
every Claude test file's name starts with `Claude` or `claude`, and no other
file is matched (Codex's or the orchestration's tests, once lifted, are not),
wherever the checkout lives. (It replaced a positional filter, `claude`,
which Vitest matches as a lower-cased substring of each path under `--dir`: it
selected the same 16 files, but would also take any later test with `claude`
anywhere in its path.) CI does not run it (see "Consola's side"). `tsconfig.json` is `provider-pi`'s with t3's server `lib`,
since its typecheck also checks the server files its entries reach; under
the name `t3` those files pass the Effect checks unchanged here too.

What each entry reaches matters to anything that bundles it. `./server` reaches
67 lifted files and, among native or vendor code, the Claude Agent SDK,
`ffi-rs` (through `src/policy/ManagedPolicy.ts`), the `client` subpaths of the
other providers, `provider-acp`'s `server/AcpSessionRuntime` (since 42.7,
`@consola/harness-core`'s `server/posixProcessTree` in its place, so no
`harness-acp`) and the source-control packages' `server/driver` subpaths, so not the Cursor SDK. `./testing` reaches
the whole Claude closure below, `@t3tools/provider-cursor/server` (and with it
`@cursor/sdk`) included, and is for tests only. The table under `server-orchestration`, "What each entry
reaches", lists every entry of the three entry packages.

### `@t3tools/provider-codex` (`packages/provider-codex`)

Gone: Codex was forked out into `@consola/harness-codex` ("The Codex harness",
above). What follows is what the entry package was at the last copy.

Codex's adapter, driver and replay testkit, re-exported. A thin entry package
like `provider-claude`: `package.json`, `tsconfig.json`, `vitest.config.ts`
and three entry files that only re-export from `t3/…`.

| Export | Re-exports | From |
|---|---|---|
| `./server` | `CodexDriver`, `type CodexDriverEnv`; the module as `CodexAdapterV2` (as t3's server imports it); `CODEX_DRIVER_KIND`, `createCodexAdapterV2`, `type CodexAdapterV2DriverEnv` | `t3/provider/Drivers/CodexDriver.ts`, `t3/orchestration-v2/Adapters/CodexAdapterV2.ts` |
| `./settings` | `CodexSettings` | `@t3tools/contracts`, where t3 defines it |
| `./testing` | everything `CodexAdapterV2.testkit.ts` exports (`CodexOrchestratorReplayHarness`, `withCodexReplayChildMetadata`, `layer`, the replay errors) | `t3/orchestration-v2/Adapters/CodexAdapterV2.testkit.ts` |

No `./client`, for the reason `provider-claude` has none: t3 has no Codex
client module (Codex's client is an object in `@t3tools/client-runtime`'s
`providerClients` registry). t3 does not export a `CODEX_PROVIDER` constant
(`CodexAdapterV2.ts` keeps it module-private); `CODEX_DRIVER_KIND`, which is
that value, is exported instead.

Its `test` runs the Codex tests of the lifted tree with the server's own
Vitest, as `provider-claude`'s does, with `include`
`src/**/{Codex,codex}*.test.ts`: the 20 test files whose names start with
`Codex` or `codex`, and no other (Claude's glob, `{Claude,claude}*`, selects
none of them, and its 16 files are unchanged). The config spreads the
server's `vitest.config.ts`, so the test that is not run here is skipped in
both. CI needs no edit: it runs every lifted test once, in `t3`, and leaves out
the packages that depend on `t3` (`--filter "!...^t3"`), which includes this one.

What each entry reaches matters to anything that bundles it. `./server`
reaches 247 lifted files and, among native or vendor code, only `ffi-rs`
(through `src/policy/ManagedPolicy.ts`) and the `client` and `server/driver`
subpaths of the other providers and source-control packages: neither the
Claude Agent SDK nor the Cursor SDK. `./testing` reaches the whole lifted
tree's testkit (the same one `provider-claude`'s does, Cursor SDK included) and
is for tests only.

### `@t3tools/server-orchestration` (`packages/server-orchestration`)

t3's event ingestion, run-lifecycle services, projection reducers and shared
replay testkit, re-exported. A thin entry package like `provider-codex`:
`package.json`, `tsconfig.json`, `vitest.config.ts` and three entry files that
only re-export from `t3/…` (and, for one reducer, from the copied
`@t3tools/client-runtime`). Every module is exported as a namespace, as t3's
server imports it (`import * as X from "./X.ts"`), so the `layer`, `make` and
errors of one do not collide with another's.

| Export | Re-exports | From |
|---|---|---|
| `./server` | `ProviderEventIngestor` (turns `ProviderAdapterV2Event`s into `OrchestrationV2DomainEvent`s: `ProviderEventIngestorV2`, `layer`, `ProviderEventIngestInput`), `ProviderCommitBatch` (`make`, `enabled`, `CommitBatchError`), `RunExecutionService` (`RunExecutionServiceV2`, `layer`, `routeProviderEvent`, `makeInterruptResultTurnItem`, …), `ProviderSessionManager` (`ProviderSessionManagerV2`, `layer`, `layerWithOptions`, …), `EventSink`, `EventStore`, `ProjectionStore` (the services the ingestion needs); `makeAssistantStreamingFilter`, `splitBufferedAssistantText` | `t3/orchestration-v2/{ProviderEventIngestor,ProviderCommitBatch,RunExecutionService,ProviderSessionManager,EventSink,EventStore,ProjectionStore,assistantStreaming}.ts` |
| `./projection` | `applyToProjection`, `emptyProjection`, `ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION` (the server's reducer); `applyOrchestrationV2ProjectionEvent`, `getProjectionArrayReplacementIndex`, `type ApplyOrchestrationV2ProjectionEventOptions` (the reducer clients apply to what the wire sends) | `t3/orchestration-v2/ProjectionStore.ts`; `@t3tools/client-runtime/state/orchestration-v2-projection` |
| `./testing` | everything `OrchestratorScenario.ts` exports (`runOrchestratorV2Scenario`, the step types and error); namespaces `ProviderReplayHarness`, `ProviderReplayFixtures`, `ProjectionReplay`, `ReplayFixtureShared` (`fixtures/shared.ts`: the prompts, model selections, policies and `assert*` helpers the scenarios use); `ORCHESTRATOR_REPLAY_FIXTURES` | `t3/orchestration-v2/testkit/…` |

**Where the reducers live.** t3 has two. The server's is `applyToProjection`
(with `emptyProjection`), defined in `ProjectionStore.ts` but not called by it
or by `EventSink.ts`: `ProjectionStoreV2` writes its SQL rows itself when
`EventSinkV2` hands it events. The function is applied in memory by
`Orchestrator.ts` (not in an entry of this package), which folds events into a
whole `OrchestrationV2ThreadProjection` (`emptyProjection` at line 1939,
`applyToProjection` at lines 1947, 7304, 7336, 7360 and 7416; its only
non-test callers). It is a plain function, but its file also holds the SQLite
layer, so importing it loads `effect/sql`. The reducer clients apply to what
the wire sends is `applyOrchestrationV2ProjectionEvent` in
`@t3tools/client-runtime` (already copied). `./projection` exports both.

**What the ingestion needs from persistence** (the host's thread runtime must
provide in-memory versions; nothing here builds them), read from the
`yield*`s of each layer:

- `ProviderEventIngestor.layer` (`ProviderEventIngestor.ts` lines 252-261)
  requires `EventSinkV2`, `GitVcsDriver`, `IdAllocatorV2`, `ProjectionStoreV2`,
  `ThreadCommandExecutor` and `ProviderInstanceRegistry`; it also reads
  `ProviderTurnAnalytics`, `AgentScope` and `UsageLimitResetFallback`
  (references with defaults).
- `EventSinkV2.layer` (`EventSink.ts` lines 286-293) requires `SqlClient`,
  `ThreadViewers`, `CommandReceiptStoreV2`, `EffectOutboxV2`, `EventStoreV2`,
  `ProjectionStoreV2`, `ProjectStoreV2` and `TurnItemPositionStoreV2`.
  The ingestor's output goes through its `write`, `writeWithEffects`,
  `writeIfRunCurrent`, `withProviderBatch` and `consumeProviderEvents`
  (batched by `ProviderCommitBatch`); the ingestor reads current state back
  through `ProjectionStoreV2` (the control reads its `ProjectionStoreV2Shape`
  lists).
- `EventStoreV2` holds the stored events (append, read, a sequence, publish
  after commit); the other stores beneath `EventSinkV2` are SQLite-backed
  (`persistence/…`). `RunExecutionService` and `ProviderSessionManager` sit
  above these, plus the adapter registry.

An in-memory host therefore replaces `EventStoreV2` and `ProjectionStoreV2`
(the two that own the data), and either fakes the other stores beneath
`EventSinkV2` or runs t3's own layers over an in-memory `SqlClient`
(`node:sqlite` `:memory:` works here: the tests do exactly that).

**What each entry reaches** (does a bundle of it contain `@cursor/sdk`?).
Derived by a transitive import walk, not by reasoning: a breadth-first
walk from each entry file over every `import`, `export … from` (with `export *
as` namespaces) and `new URL(…, import.meta.url)`, resolving relative paths,
`t3/…` and each vendored package's own `exports` map (type-only imports count,
so it over-approximates), and recording any file that imports `@cursor/sdk`.
The walker was a throwaway script (TypeScript's `preProcessFile` plus a regex
for `export … from`), not committed; a file's count is its reachable files in
the lifted tree and the copied packages. The counts below are `c1bc3845`'s,
walked again for the last copy (the same walker gives `d51d8c47`'s counts,
414, 81, 972 and so on, on the copy before it). Each "yes" is 13 files of
`provider-cursor/src/server` that import the SDK.

| Package | Entry | Reaches `@cursor/sdk`? | Through |
|---|---|---|---|
| `provider-claude` | `./server` (427 files) | no | the Claude Agent SDK, `ffi-rs`, the other providers' `client` subpaths, `provider-acp`'s `server/AcpSessionRuntime` (since 42.7, `@consola/harness-core`'s `server/posixProcessTree` in its place) and the source-control `server/driver` subpaths |
| `provider-claude` | `./settings` (84) | no | |
| `provider-claude` | `./testing` (1,029) | yes | `ClaudeAdapterV2.testkit.ts` → `testkit/ProviderReplayHarness.ts` → `workspace/restoreMissingWorktree.ts` → `terminal/Manager.ts` → `provider/ProviderInstanceRegistryHydration.ts` → `provider/ProviderOrchestrationAdapterInfrastructure.ts` → `@t3tools/provider-cursor/server/CursorAgentSdk` (and `CursorAgentSdkProcessRunner`, `CursorSdk`); also `provider/builtInDrivers.ts` → `provider-cursor/server` |
| `provider-codex` | `./server` (618) | no | `ffi-rs`, the `client` and `server/driver` subpaths of other providers |
| `provider-codex` | `./settings` (84) | no | |
| `provider-codex` | `./testing` (1,030) | yes | the same chain, from `CodexAdapterV2.testkit.ts` |
| `server-orchestration` | `./projection` (290) | no | |
| `server-orchestration` | `./server` (961) | yes | `RunExecutionService.ts` → `RunFinalizationService.ts` → `vcs/VcsStatusBroadcaster.ts` → `git/GitWorkflowService.ts` → `git/GitManager.ts` → `project/ProjectSetupScriptRunner.ts` → `terminal/Manager.ts` → `provider/ProviderInstanceRegistryHydration.ts` → `provider/ProviderOrchestrationAdapterInfrastructure.ts` → `provider-cursor/server/CursorAgentSdk` and `CursorAgentSdkProcessRunner` |
| `server-orchestration` | `./testing` (1,314) | yes | the same chain, from `ProviderReplayHarness.ts` |

Walked one level down, from the modules `./server` re-exports (each its own
start): `ProviderCommitBatch.ts` (1 file), `assistantStreaming.ts` (86),
`EventStore.ts` (88), `ProjectionStore.ts` (286), `EventSink.ts` (302),
`ProviderEventIngestor.ts` (500) and `ProviderSessionManager.ts` (678) reach no
`@cursor/sdk`; `RunExecutionService.ts` (960) does, through
`RunFinalizationService.ts` as above. (`ProviderInstanceRegistryHydration.ts`
itself reaches it through `ProviderOrchestrationAdapterInfrastructure.ts` and
`builtInDrivers.ts`.) So a bundle that must not contain the Cursor SDK can
take: `provider-claude`'s `./server` and `./settings`, `provider-codex`'s
`./server` and `./settings`, `server-orchestration`'s `./projection`, and,
by deep path rather than the `./server` barrel (`t3/orchestration-v2/<file>.ts`,
with a bundler that follows imports exactly), `ProviderEventIngestor`,
`ProviderCommitBatch`, `ProviderSessionManager`, `EventSink`, `EventStore`,
`ProjectionStore` and `assistantStreaming`. It cannot take
`server-orchestration`'s `./server` barrel (because of `RunExecutionService`),
nor any `./testing`. A barrel that omits `RunExecutionService` would need a new
entry file in Consola's own package, a later task's call.

**Replay scenarios** are under `testkit/fixtures/<scenario>/` (`input.ts`, and
per driver `<driver>_output.ts` and `<driver>_transcript.ndjson`). The 96
scenario folders `fixtures/index.ts` names are lifted (t3 has 106; the other
ten only t3's other orchestrator tests read). These have a Claude transcript
(37):
`claude_auto_mode`, `claude_auto_mode_unavailable` (both new at `c1bc3845`),
`claude_background_monitor_wake`, `claude_background_subagent_after_root`,
`claude_background_subagent_lifecycle`, `claude_background_task_after_root`,
`claude_background_task_interrupt`, `claude_background_task_wake`,
`claude_background_wake_before_queued_prompt`,
`claude_background_wake_before_queued_prompt_no_echo`,
`claude_compact_after_peer_turn`, `claude_compact_after_peer_turn_no_echo`,
`claude_compact_after_resume_wake`, `claude_idle_resume`,
`claude_local_bash_task`, `claude_mcp_tool_presentation`,
`claude_nested_background_subagent_wake`, `claude_nested_subagent_model`,
`claude_result_is_error`, `command_output_streaming`, `message_steering`,
`multi_turn`, `multi_turn_restart`, `queued_turn`, `simple`, `subagent`,
`thread_rollback`, `tool_call_denied_write`, `tool_call_read_only`,
`tool_call_read_only_on_request`, `tool_call_restricted_granular`,
`tool_call_workspace_never`, `turn_interrupt`, `turn_interrupt_mid_tool`,
`turn_interrupt_restart`, `usage_limit`, `web_search`. These have a Codex
transcript (24): `codex_model_reroute`, `command_output_streaming`,
`message_steering`, `multi_turn`, `plan_questions`, `proposed_plan`,
`queued_turn`, `simple`, `subagent`, `subagent_continue`, `subagent_v2`,
`subagent_v2_approval`, `subagent_v2_nested`, `subagent_v2_nested_approval`,
`thread_rollback`, `thread_rollback_after_restart`,
`thread_rollback_to_stopped_turn`, `todo_list`,
`tool_call_read_only_on_request`, `tool_call_restricted_granular`,
`tool_call_workspace_never`, `turn_interrupt`, `turn_interrupt_mid_tool`,
`web_search`. `fixtures/index.ts` (`ORCHESTRATOR_REPLAY_FIXTURES`) lists them
all, for every driver; only Claude's and Codex's transcripts are lifted.

Its `test` runs the ingestion and projection tests of the lifted tree with the
server's own Vitest, as the other entry packages' do. Its `include` names the
15 files one by one, since their names share no prefix:
`orchestration-v2/{EventSink,ProjectionControlReads,ProjectionMaintenance,ProjectionRecovery,ProjectionSettlement,ProjectionStore,ProviderCommitBatch,ProviderEventIngestor,ProviderSessionManager,RunExecutionService,SubagentProjection,ThreadLiveEventCoalescer,WireProjection}.test.ts`,
`orchestration-v2/assistantStreaming.test.ts` and
`orchestration-v2/testkit/ProviderReplayHarness.test.ts`. The three entry
packages' selections are disjoint (checked with `vp test list --filesOnly`: no
file is in two) and together they are all 51 test files of the lifted tree, so
none is in no selection. CI needs no edit: it runs every lifted test once, in
`t3`, and leaves out the packages that depend on `t3`.

### What is lifted, and why

Seeds, as the Claude lift asked for them (paths under `src/`):

- `orchestration-v2/Adapters/`: `ClaudeAdapterV2.ts`, its tests
  (`ClaudeAdapterV2.test.ts`, `ClaudeAgentSdkQueryRunner.test.ts`),
  `ClaudeAdapterV2.testkit.ts`, `ClaudeTaskOutputTail.ts` (+ test),
  `ProviderTextDeltaCoalescer.ts`, `claudeWorkflowProgress.ts` (+ test)
- `provider/Drivers/Claude*.ts` (`ClaudeDriver`, `ClaudeExecutable`,
  `ClaudeHome`, `ClaudeMaintenance`, `ClaudeSkillDispatch`, `ClaudeSkills`,
  with their tests)
- `provider/Claude*.ts` (`ClaudeCapabilitiesProbe.test`,
  `ClaudeCodeModelRoutes`, `ClaudeModelCatalog`,
  `ClaudeModelCatalog.testFixtures`, `ClaudeModelManifest`, `ClaudeProvider`,
  `ClaudeTurnTokenUsage`, with their tests)
- `provider/claudeUsageLimits.ts`, `provider/claudeResetCredits.ts` (+ tests)
- `claudeModelOptions.ts` (+ test), `claudeHistoryWorker.ts`,
  `claude-history-worker.ts` (the script `ClaudeAdapterV2.ts` runs by path,
  `new URL("../../claude-history-worker.ts", import.meta.url)`)
- `orchestration-v2/testkit/ClaudeReplayFixtures.integration.test.ts`, the
  test that runs Claude's replay fixtures through the testkit

And one for a copied package's tests: `cli/sshHelper.ts`.
`packages/ssh/src/launcherTestHarness.ts` runs
`<t3 root>/apps/server/src/cli/sshHelper.ts`, a path it builds from its own
location, so without it two `ssh` tests fail on every OS. Its closure is
otherwise inside the Claude one.

From the seeds, every relative `import`, `export … from` and `import()` (read
with TypeScript's own import scanner, so nothing in a comment counts), every
`new URL("<relative path>", import.meta.url)` and every `vi.mock("<relative
path>")` was followed until no new file appeared. Data files: the
`claude_transcript.ndjson` replay transcripts `fixtures/index.ts` names for
`claudeAgent` (35 at `d51d8c47`, 37 at `c1bc3845`). The other drivers' transcripts it names are not copied (no
lifted test reads them), nor the five Claude transcripts only t3's other
orchestrator tests read (`claude_subagent_resume_after_restart`,
`thread_fork_native`, `thread_fork_native_fork_local_rollback`,
`thread_fork_native_prior_turn`, `thread_merge_back_siblings`).

That walk, at `d51d8c47`, gave the Claude lift's 756 files (721 source files
and 35 transcripts). At `c1bc3845` the last copy walked every lift's seeds at
once ("The last copy of the lifted tree", below): 912 files, 851 source files
(357,048 lines) and 61 transcripts (5,199 lines). By directory:

| Files | Lines | Directory |
|---:|---:|---|
| 280 | 18,357 | `src/orchestration-v2/testkit/fixtures` (219 scenario `input.ts`/`output.ts`, 61 transcripts) |
| 147 | 9,086 | `src/persistence` (SQLite and its migrations) |
| 119 | 177,797 | `src/orchestration-v2` (the rest: OrchestratorV2, its services, adapters, testkit) |
| 108 | 39,855 | `src/provider` |
| 30 | 7,428 | `src/*.ts` |
| 22 | 8,141 | `src/mcp` |
| 19 | 8,465 | `src/device` |
| 16 | 8,570 | `src/workflows` |
| 15 | 8,101 | `src/project` |
| 14 | 15,017 | `src/vcs` |
| 11 each | | `src/cloud`, `src/workspace` |
| 10 | 5,020 | `src/auth` |
| 9 | 3,034 | `src/textGeneration` |
| 7 each | | `src/scheduledTasks`, `src/sourceControl` |
| 5 each | | `src/git`, `src/peer`, `src/policy`, `src/preview`, `src/process`, `src/pullRequest`, `src/resourceTelemetry` |
| 1–4 each | | `src/issue`, `mcpApps`, `secrets`, `telemetry`, `checkpointing`, `environment`, `guest`, `htmlRender`, `usage`, `background`, `cli`, `desktopUpdate`, `feedback`, `observability`, `scheduling`, `terminal`, `assets`, `milestones`, `speech`, `testUtils`, `utils`; `scripts/dev-replay-agent.ts`, `schema/expo.graphql.ts` |

The Claude adapter and driver alone reach 67 of these files. The rest comes
through the tests and the testkit, and a few imports pull in most of it:

- `ClaudeAdapterV2.testkit.ts` → `orchestration-v2/testkit/ProviderReplayHarness.ts`,
  which builds t3's whole OrchestratorV2 over SQLite: `persistence/Sqlite.ts`
  with every migration, `Orchestrator`, `EffectWorker`, the checkpoint, run,
  thread and provider services, the MCP session registry, VCS and git. 483
  lifted files hang off this one import (448 at `d51d8c47`). Through it, too:
  `EffectWorker.ts` → `ResourceCleanupService.ts` → `device/DeviceService.ts`
  (Expo, EAS and SSH device hosts, hence `@t3tools/ssh` and
  `schema/expo.graphql.ts`), and `RunFinalizationService.ts` →
  `workspace/WorkspaceEntries.ts` → `WorkspaceSearchIndex.ts`
  (`@ff-labs/fff-node`).
- `ClaudeAdapterV2.test.ts` → `mcp/toolkits/project/tools.ts` →
  `ThreadLaunchService.ts` → `terminal/Manager.ts` →
  `provider/ProviderInstanceRegistryHydration.ts`, which reaches
  `provider/builtInDrivers.ts` (every built-in driver: Codex with
  `CodexAdapterV2.ts`, Antigravity, and the packaged providers' `server`
  entries) and `scripts/dev-replay-agent.ts`.
- `ClaudeAdapterV2.ts` → `serverSettings.ts` → `policy/ManagedPolicy.ts`
  (`ffi-rs`) → `policy/managedLimits.ts` (`@t3tools/tailscale`).
- `ClaudeReplayFixtures.integration.test.ts` → `testkit/fixtures/index.ts`,
  which imports every replay scenario's `input.ts` and `output.ts`, for every
  driver.

Every lifted file is byte-identical to `c1bc3845` (checked by comparing each
one with the clone), `tsconfig.json` included. The paths, relative to
`apps/server/`, as the last copy left them:

<details>
<summary>All 912 lifted paths, and t3's <code>tsconfig.json</code></summary>

```
schema/expo.graphql.ts
scripts/dev-replay-agent.ts
src/assets/MediaFile.ts
src/attachmentPaths.ts
src/attachmentStore.ts
src/auth/EnvironmentAuth.ts
src/auth/EnvironmentAuthPolicy.ts
src/auth/PairingGrantStore.ts
src/auth/PayloadSigner.ts
src/auth/ReusableDevAuth.ts
src/auth/ServerSecretStore.ts
src/auth/SessionStore.ts
src/auth/dpop.ts
src/auth/serverInternalPaths.ts
src/auth/utils.ts
src/background/BackgroundPolicy.ts
src/background/HostPowerMonitor.ts
src/checkpointing/CheckpointStore.ts
src/checkpointing/Diffs.ts
src/checkpointing/Errors.ts
src/claude-history-worker.ts
src/claudeHistoryWorker.ts
src/claudeModelOptions.test.ts
src/claudeModelOptions.ts
src/cli/invocation.ts
src/cli/sshHelper.ts
src/cloud/ManagedEndpointRuntime.ts
src/cloud/RelayClientLedger.ts
src/cloud/bootService.ts
src/cloud/config.ts
src/cloud/pinnedRuntime.ts
src/cloud/selfUpdate.ts
src/cloud/serviceLauncherClient.ts
src/cloud/servicePreflight.ts
src/cloud/serviceProtocol.ts
src/cloud/serviceSelectionLock.ts
src/cloud/userManagerOom.ts
src/codexModelOptions.test.ts
src/codexModelOptions.ts
src/config.ts
src/desktopUpdate/DesktopAppUpdate.ts
src/desktopUpdate/DesktopUpdateMarker.ts
src/device/AgentDeviceShim.ts
src/device/AgentDeviceTarget.ts
src/device/DeviceActions.ts
src/device/DeviceHost.ts
src/device/DeviceHubOperations.ts
src/device/DeviceService.ts
src/device/DeviceToolchain.ts
src/device/EasDeviceHost.ts
src/device/ExpoApi.graphql.ts
src/device/ExpoApi.ts
src/device/LocalDeviceHost.ts
src/device/SimlockDeviceHost.ts
src/device/SshDeviceHost.ts
src/device/deviceHubNodeArgs.ts
src/device/deviceToolMaintenance.ts
src/device/deviceToolVersions.json
src/device/easProjectId.ts
src/device/localSshDeviceHost.ts
src/device/sshDeviceScript.ts
src/environment/ServerEnvironment.ts
src/environment/ServerEnvironmentLabel.ts
src/environment/ServerEnvironmentMachine.ts
src/environmentTheme.ts
src/feedback/FeedbackReport.ts
src/feedback/FeedbackStore.ts
src/git/GitManager.ts
src/git/GitWorkflowService.ts
src/git/detachStackFrame.ts
src/git/linkCreatedPullRequest.ts
src/git/remoteRefs.ts
src/guest/GuestShareService.ts
src/guest/guestAttachments.ts
src/guest/guestView.ts
src/htmlRender/HtmlRender.ts
src/htmlRender/headlessChrome.ts
src/htmlRender/publicProxy.ts
src/httpCors.ts
src/imageMime.ts
src/issue/IssueService.ts
src/issue/IssueTrackerHostLive.ts
src/issue/IssueTrackerRegistry.ts
src/issue/linkedThreads.ts
src/legacyServerOwner.ts
src/mcp/McpInvocationContext.ts
src/mcp/McpSessionRegistry.testkit.ts
src/mcp/McpSessionRegistry.ts
src/mcp/McpToolExposure.ts
src/mcp/OrchestratorMcpService.ts
src/mcp/PreviewAutomationBroker.ts
src/mcp/ThreadMetadataMcpService.ts
src/mcp/WorktreeMcpService.ts
src/mcp/delegatedTaskModes.ts
src/mcp/firstLineTitle.ts
src/mcp/linkOrigin.ts
src/mcp/threadAccess.ts
src/mcp/toolkits/attachment/input.ts
src/mcp/toolkits/environment/tools.ts
src/mcp/toolkits/html/tools.ts
src/mcp/toolkits/message/tools.ts
src/mcp/toolkits/orchestrator/tools.ts
src/mcp/toolkits/previewControls/tools.ts
src/mcp/toolkits/project/tools.ts
src/mcp/toolkits/theme/tools.ts
src/mcp/toolkits/thread/tools.ts
src/mcp/toolkits/worktree/tools.ts
src/mcpApps/McpAppModelContext.ts
src/mcpApps/McpAppRequests.ts
src/mcpApps/McpAppSnapshot.ts
src/mcpApps/McpSignIn.ts
src/milestones/MilestoneHub.ts
src/noCopyOnWrite.ts
src/observability/Attributes.ts
src/observability/Metrics.ts
src/orchestration-v2/Adapters/AntigravityAdapterV2.ts
src/orchestration-v2/Adapters/ClaudeAdapterV2.test.ts
src/orchestration-v2/Adapters/ClaudeAdapterV2.testkit.ts
src/orchestration-v2/Adapters/ClaudeAdapterV2.ts
src/orchestration-v2/Adapters/ClaudeAgentSdkQueryRunner.test.ts
src/orchestration-v2/Adapters/ClaudeTaskOutputTail.test.ts
src/orchestration-v2/Adapters/ClaudeTaskOutputTail.ts
src/orchestration-v2/Adapters/CodexAdapterV2.test.ts
src/orchestration-v2/Adapters/CodexAdapterV2.testkit.ts
src/orchestration-v2/Adapters/CodexAdapterV2.ts
src/orchestration-v2/Adapters/ProviderTextDeltaCoalescer.ts
src/orchestration-v2/Adapters/claudeWorkflowProgress.test.ts
src/orchestration-v2/Adapters/claudeWorkflowProgress.ts
src/orchestration-v2/CheckpointCaptureService.ts
src/orchestration-v2/CheckpointRestoreSafety.ts
src/orchestration-v2/CheckpointRollbackService.ts
src/orchestration-v2/CheckpointService.ts
src/orchestration-v2/CommandOutputHub.ts
src/orchestration-v2/CommandPolicy.ts
src/orchestration-v2/CommandReceiptStore.ts
src/orchestration-v2/ContextHandoffDelivery.ts
src/orchestration-v2/ContextHandoffService.ts
src/orchestration-v2/DispatchModeLimit.ts
src/orchestration-v2/EffectOutbox.ts
src/orchestration-v2/EffectWorker.ts
src/orchestration-v2/EventSink.test.ts
src/orchestration-v2/EventSink.ts
src/orchestration-v2/EventStore.ts
src/orchestration-v2/GuestShareDecider.ts
src/orchestration-v2/LiveStreamBudget.ts
src/orchestration-v2/NotificationMailbox.ts
src/orchestration-v2/Orchestrator.ts
src/orchestration-v2/PendingSettleScripts.ts
src/orchestration-v2/ProjectCommands.ts
src/orchestration-v2/ProjectStore.ts
src/orchestration-v2/ProjectionControlReads.test.ts
src/orchestration-v2/ProjectionMaintenance.test.ts
src/orchestration-v2/ProjectionMaintenance.ts
src/orchestration-v2/ProjectionRecovery.test.ts
src/orchestration-v2/ProjectionSettlement.test.ts
src/orchestration-v2/ProjectionStore.test.ts
src/orchestration-v2/ProjectionStore.ts
src/orchestration-v2/ProviderAdapterRegistry.ts
src/orchestration-v2/ProviderCommitBatch.test.ts
src/orchestration-v2/ProviderCommitBatch.ts
src/orchestration-v2/ProviderContinuationService.ts
src/orchestration-v2/ProviderEventIngestor.test.ts
src/orchestration-v2/ProviderEventIngestor.ts
src/orchestration-v2/ProviderRuntimeRecoveryService.ts
src/orchestration-v2/ProviderSessionManager.test.ts
src/orchestration-v2/ProviderSessionManager.ts
src/orchestration-v2/ProviderSessionTransitionPolicy.ts
src/orchestration-v2/ProviderSwitchService.ts
src/orchestration-v2/ProviderTurnControlService.ts
src/orchestration-v2/ProviderTurnStartService.testkit.ts
src/orchestration-v2/ProviderTurnStartService.ts
src/orchestration-v2/PullRequestSyncReactor.ts
src/orchestration-v2/QueuedRunOrder.ts
src/orchestration-v2/ResourceCleanupService.ts
src/orchestration-v2/RestartBackgroundNote.ts
src/orchestration-v2/RestartContinuation.ts
src/orchestration-v2/RunExecutionService.test.ts
src/orchestration-v2/RunExecutionService.ts
src/orchestration-v2/RunFinalizationService.ts
src/orchestration-v2/RunMetrics.ts
src/orchestration-v2/RuntimePolicy.ts
src/orchestration-v2/RuntimeRequestService.ts
src/orchestration-v2/ShellStream.ts
src/orchestration-v2/SubagentProjection.test.ts
src/orchestration-v2/ThreadCommandExecutor.ts
src/orchestration-v2/ThreadDeletion.ts
src/orchestration-v2/ThreadFind.ts
src/orchestration-v2/ThreadForkService.ts
src/orchestration-v2/ThreadIssueService.ts
src/orchestration-v2/ThreadLaunchService.ts
src/orchestration-v2/ThreadLiveEventCoalescer.test.ts
src/orchestration-v2/ThreadLiveEventCoalescer.ts
src/orchestration-v2/ThreadManagementService.ts
src/orchestration-v2/ThreadSearch.ts
src/orchestration-v2/ThreadSettlementService.ts
src/orchestration-v2/ThreadStream.ts
src/orchestration-v2/ThreadTitleRegenerationService.ts
src/orchestration-v2/ThreadViewers.ts
src/orchestration-v2/TurnItemPositionStore.ts
src/orchestration-v2/UsageLimitRecoveryWorker.ts
src/orchestration-v2/UserFacingErrors.ts
src/orchestration-v2/WireProjection.test.ts
src/orchestration-v2/WireProjection.ts
src/orchestration-v2/WorktreeBranchSync.ts
src/orchestration-v2/assistantStreaming.test.ts
src/orchestration-v2/assistantStreaming.ts
src/orchestration-v2/contextBoundary.ts
src/orchestration-v2/deferredCommandMessage.ts
src/orchestration-v2/delegatedTaskMessage.ts
src/orchestration-v2/legacy/LegacyV1ThreadImporter.ts
src/orchestration-v2/messageSearchIndex.ts
src/orchestration-v2/modelSwitch.ts
src/orchestration-v2/noPullRequestRechecks.ts
src/orchestration-v2/placeholderThreadTitle.ts
src/orchestration-v2/pullRequestWatch.ts
src/orchestration-v2/runInterruptResult.ts
src/orchestration-v2/runOutput.ts
src/orchestration-v2/runtimeLayer.ts
src/orchestration-v2/testkit/ClaudeReplayFixtures.integration.test.ts
src/orchestration-v2/testkit/CodexReplayFixtures.integration.test.ts
src/orchestration-v2/testkit/CommandOutputRecorder.ts
src/orchestration-v2/testkit/DeterministicRuntime.ts
src/orchestration-v2/testkit/OrchestratorScenario.ts
src/orchestration-v2/testkit/ProjectionReplay.ts
src/orchestration-v2/testkit/ProviderReplayFixtures.ts
src/orchestration-v2/testkit/ProviderReplayHarness.test.ts
src/orchestration-v2/testkit/ProviderReplayHarness.ts
src/orchestration-v2/testkit/ReplayRuntimeInstructions.ts
src/orchestration-v2/testkit/fixtures/acp_titled_multiselect/input.ts
src/orchestration-v2/testkit/fixtures/acp_titled_multiselect/output.ts
src/orchestration-v2/testkit/fixtures/claude_auto_mode/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_auto_mode/input.ts
src/orchestration-v2/testkit/fixtures/claude_auto_mode/output.ts
src/orchestration-v2/testkit/fixtures/claude_auto_mode_unavailable/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_auto_mode_unavailable/input.ts
src/orchestration-v2/testkit/fixtures/claude_auto_mode_unavailable/output.ts
src/orchestration-v2/testkit/fixtures/claude_background_monitor_wake/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_background_monitor_wake/input.ts
src/orchestration-v2/testkit/fixtures/claude_background_monitor_wake/output.ts
src/orchestration-v2/testkit/fixtures/claude_background_subagent_after_root/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_background_subagent_after_root/input.ts
src/orchestration-v2/testkit/fixtures/claude_background_subagent_after_root/output.ts
src/orchestration-v2/testkit/fixtures/claude_background_subagent_lifecycle/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_background_subagent_lifecycle/input.ts
src/orchestration-v2/testkit/fixtures/claude_background_subagent_lifecycle/output.ts
src/orchestration-v2/testkit/fixtures/claude_background_task_after_root/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_background_task_after_root/input.ts
src/orchestration-v2/testkit/fixtures/claude_background_task_after_root/output.ts
src/orchestration-v2/testkit/fixtures/claude_background_task_interrupt/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_background_task_interrupt/input.ts
src/orchestration-v2/testkit/fixtures/claude_background_task_interrupt/output.ts
src/orchestration-v2/testkit/fixtures/claude_background_task_wake/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_background_task_wake/input.ts
src/orchestration-v2/testkit/fixtures/claude_background_task_wake/output.ts
src/orchestration-v2/testkit/fixtures/claude_background_wake_before_queued_prompt/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_background_wake_before_queued_prompt/input.ts
src/orchestration-v2/testkit/fixtures/claude_background_wake_before_queued_prompt/output.ts
src/orchestration-v2/testkit/fixtures/claude_background_wake_before_queued_prompt_no_echo/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_background_wake_before_queued_prompt_no_echo/input.ts
src/orchestration-v2/testkit/fixtures/claude_background_wake_before_queued_prompt_no_echo/output.ts
src/orchestration-v2/testkit/fixtures/claude_compact_after_peer_turn/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_compact_after_peer_turn/input.ts
src/orchestration-v2/testkit/fixtures/claude_compact_after_peer_turn/output.ts
src/orchestration-v2/testkit/fixtures/claude_compact_after_peer_turn_no_echo/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_compact_after_peer_turn_no_echo/output.ts
src/orchestration-v2/testkit/fixtures/claude_compact_after_resume_wake/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_compact_after_resume_wake/input.ts
src/orchestration-v2/testkit/fixtures/claude_compact_after_resume_wake/output.ts
src/orchestration-v2/testkit/fixtures/claude_idle_resume/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_idle_resume/input.ts
src/orchestration-v2/testkit/fixtures/claude_idle_resume/output.ts
src/orchestration-v2/testkit/fixtures/claude_local_bash_task/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_local_bash_task/input.ts
src/orchestration-v2/testkit/fixtures/claude_local_bash_task/output.ts
src/orchestration-v2/testkit/fixtures/claude_mcp_tool_presentation/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_mcp_tool_presentation/input.ts
src/orchestration-v2/testkit/fixtures/claude_mcp_tool_presentation/output.ts
src/orchestration-v2/testkit/fixtures/claude_nested_background_subagent_wake/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_nested_background_subagent_wake/input.ts
src/orchestration-v2/testkit/fixtures/claude_nested_background_subagent_wake/output.ts
src/orchestration-v2/testkit/fixtures/claude_nested_subagent_model/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_nested_subagent_model/input.ts
src/orchestration-v2/testkit/fixtures/claude_nested_subagent_model/output.ts
src/orchestration-v2/testkit/fixtures/claude_result_is_error/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/claude_result_is_error/input.ts
src/orchestration-v2/testkit/fixtures/claude_result_is_error/output.ts
src/orchestration-v2/testkit/fixtures/codex_model_reroute/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/codex_model_reroute/output.ts
src/orchestration-v2/testkit/fixtures/command_output_streaming/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/command_output_streaming/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/command_output_streaming/input.ts
src/orchestration-v2/testkit/fixtures/command_output_streaming/output.ts
src/orchestration-v2/testkit/fixtures/fx_early_stop/fx_output.ts
src/orchestration-v2/testkit/fixtures/fx_early_stop/input.ts
src/orchestration-v2/testkit/fixtures/fx_subagent/fx_output.ts
src/orchestration-v2/testkit/fixtures/fx_subagent/input.ts
src/orchestration-v2/testkit/fixtures/fx_subagent_stop/fx_output.ts
src/orchestration-v2/testkit/fixtures/fx_subagent_stop/input.ts
src/orchestration-v2/testkit/fixtures/grok_auto_blocked_command/input.ts
src/orchestration-v2/testkit/fixtures/grok_auto_blocked_command/output.ts
src/orchestration-v2/testkit/fixtures/grok_background_bash/input.ts
src/orchestration-v2/testkit/fixtures/grok_background_bash/output.ts
src/orchestration-v2/testkit/fixtures/grok_background_bash_fast_wake/input.ts
src/orchestration-v2/testkit/fixtures/grok_background_bash_fast_wake/output.ts
src/orchestration-v2/testkit/fixtures/grok_background_subagent/input.ts
src/orchestration-v2/testkit/fixtures/grok_background_subagent/output.ts
src/orchestration-v2/testkit/fixtures/grok_monitor/input.ts
src/orchestration-v2/testkit/fixtures/grok_monitor/output.ts
src/orchestration-v2/testkit/fixtures/grok_prompt_error/input.ts
src/orchestration-v2/testkit/fixtures/grok_prompt_error/output.ts
src/orchestration-v2/testkit/fixtures/grok_subagent_lineage/input.ts
src/orchestration-v2/testkit/fixtures/grok_subagent_lineage/output.ts
src/orchestration-v2/testkit/fixtures/index.ts
src/orchestration-v2/testkit/fixtures/kiro_compaction/input.ts
src/orchestration-v2/testkit/fixtures/kiro_compaction/output.ts
src/orchestration-v2/testkit/fixtures/kiro_effort/input.ts
src/orchestration-v2/testkit/fixtures/kiro_effort/output.ts
src/orchestration-v2/testkit/fixtures/kiro_fork_from_turn/input.ts
src/orchestration-v2/testkit/fixtures/kiro_fork_from_turn/output.ts
src/orchestration-v2/testkit/fixtures/kiro_message_steering/input.ts
src/orchestration-v2/testkit/fixtures/kiro_message_steering/output.ts
src/orchestration-v2/testkit/fixtures/kiro_model_switch/input.ts
src/orchestration-v2/testkit/fixtures/kiro_model_switch/output.ts
src/orchestration-v2/testkit/fixtures/kiro_permission_modes/input.ts
src/orchestration-v2/testkit/fixtures/kiro_permission_modes/output.ts
src/orchestration-v2/testkit/fixtures/kiro_subagent_interrupt/input.ts
src/orchestration-v2/testkit/fixtures/kiro_subagent_interrupt/output.ts
src/orchestration-v2/testkit/fixtures/malformed_session_update/input.ts
src/orchestration-v2/testkit/fixtures/malformed_session_update/output.ts
src/orchestration-v2/testkit/fixtures/message_steering/claude_output.ts
src/orchestration-v2/testkit/fixtures/message_steering/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/message_steering/codex_output.ts
src/orchestration-v2/testkit/fixtures/message_steering/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/message_steering/cursor_output.ts
src/orchestration-v2/testkit/fixtures/message_steering/grok_output.ts
src/orchestration-v2/testkit/fixtures/message_steering/input.ts
src/orchestration-v2/testkit/fixtures/message_steering/pi_output.ts
src/orchestration-v2/testkit/fixtures/multi_turn/claude_output.ts
src/orchestration-v2/testkit/fixtures/multi_turn/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/multi_turn/codex_output.ts
src/orchestration-v2/testkit/fixtures/multi_turn/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/multi_turn/input.ts
src/orchestration-v2/testkit/fixtures/multi_turn/muse_output.ts
src/orchestration-v2/testkit/fixtures/multi_turn/pi_output.ts
src/orchestration-v2/testkit/fixtures/multi_turn_restart/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/muse_permission/input.ts
src/orchestration-v2/testkit/fixtures/muse_permission/output.ts
src/orchestration-v2/testkit/fixtures/muse_subagent_approval/input.ts
src/orchestration-v2/testkit/fixtures/muse_subagent_approval/output.ts
src/orchestration-v2/testkit/fixtures/muse_subagent_interrupt/input.ts
src/orchestration-v2/testkit/fixtures/muse_subagent_interrupt/output.ts
src/orchestration-v2/testkit/fixtures/muse_workflow/input.ts
src/orchestration-v2/testkit/fixtures/muse_workflow/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_background/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_background/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_command/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_command/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_compaction/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_compaction/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_inbox/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_inbox/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_interrupt/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_interrupt/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_missing_step_usage/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_nested_background/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_nested_background/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_permission/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_permission/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_question/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_question/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_resume_after_restart/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_resume_after_restart/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_revert/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_revert/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_simple/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_simple/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_skill/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_skill/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_subagent/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_subagent/output.ts
src/orchestration-v2/testkit/fixtures/opencode2_tool_call/input.ts
src/orchestration-v2/testkit/fixtures/opencode2_tool_call/output.ts
src/orchestration-v2/testkit/fixtures/opencode_background_wake/input.ts
src/orchestration-v2/testkit/fixtures/opencode_background_wake/output.ts
src/orchestration-v2/testkit/fixtures/opencode_child_approval/input.ts
src/orchestration-v2/testkit/fixtures/opencode_child_approval/output.ts
src/orchestration-v2/testkit/fixtures/opencode_running_child_approval/input.ts
src/orchestration-v2/testkit/fixtures/opencode_running_child_approval/output.ts
src/orchestration-v2/testkit/fixtures/opencode_subagent/input.ts
src/orchestration-v2/testkit/fixtures/opencode_subagent/output.ts
src/orchestration-v2/testkit/fixtures/pi_compaction/input.ts
src/orchestration-v2/testkit/fixtures/pi_compaction/output.ts
src/orchestration-v2/testkit/fixtures/plan_questions/codex_output.ts
src/orchestration-v2/testkit/fixtures/plan_questions/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/plan_questions/input.ts
src/orchestration-v2/testkit/fixtures/plan_questions/opencode_output.ts
src/orchestration-v2/testkit/fixtures/proposed_plan/codex_output.ts
src/orchestration-v2/testkit/fixtures/proposed_plan/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/proposed_plan/cursor_output.ts
src/orchestration-v2/testkit/fixtures/proposed_plan/input.ts
src/orchestration-v2/testkit/fixtures/provider_thread_resume/input.ts
src/orchestration-v2/testkit/fixtures/provider_thread_resume/pi_output.ts
src/orchestration-v2/testkit/fixtures/queued_cancelled_while_active/codex_output.ts
src/orchestration-v2/testkit/fixtures/queued_cancelled_while_active/input.ts
src/orchestration-v2/testkit/fixtures/queued_turn/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/queued_turn/codex_output.ts
src/orchestration-v2/testkit/fixtures/queued_turn/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/queued_turn/input.ts
src/orchestration-v2/testkit/fixtures/shared.ts
src/orchestration-v2/testkit/fixtures/simple/claude_output.ts
src/orchestration-v2/testkit/fixtures/simple/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/simple/codex_output.ts
src/orchestration-v2/testkit/fixtures/simple/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/simple/input.ts
src/orchestration-v2/testkit/fixtures/simple/pi_output.ts
src/orchestration-v2/testkit/fixtures/skill_invocation/cursor_output.ts
src/orchestration-v2/testkit/fixtures/skill_invocation/input.ts
src/orchestration-v2/testkit/fixtures/stop_background_work_after_failed_turn/input.ts
src/orchestration-v2/testkit/fixtures/stop_background_work_after_failed_turn/output.ts
src/orchestration-v2/testkit/fixtures/subagent/claude_output.ts
src/orchestration-v2/testkit/fixtures/subagent/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/subagent/codex_output.ts
src/orchestration-v2/testkit/fixtures/subagent/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/subagent/cursor_output.ts
src/orchestration-v2/testkit/fixtures/subagent/input.ts
src/orchestration-v2/testkit/fixtures/subagent/kiro_output.ts
src/orchestration-v2/testkit/fixtures/subagent_continue/codex_output.ts
src/orchestration-v2/testkit/fixtures/subagent_continue/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/subagent_continue/input.ts
src/orchestration-v2/testkit/fixtures/subagent_v2/codex_output.ts
src/orchestration-v2/testkit/fixtures/subagent_v2/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/subagent_v2/input.ts
src/orchestration-v2/testkit/fixtures/subagent_v2/muse_output.ts
src/orchestration-v2/testkit/fixtures/subagent_v2_approval/codex_output.ts
src/orchestration-v2/testkit/fixtures/subagent_v2_approval/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/subagent_v2_approval/input.ts
src/orchestration-v2/testkit/fixtures/subagent_v2_nested/codex_output.ts
src/orchestration-v2/testkit/fixtures/subagent_v2_nested/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/subagent_v2_nested_approval/codex_output.ts
src/orchestration-v2/testkit/fixtures/subagent_v2_nested_approval/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/subagent_v2_nested_approval/input.ts
src/orchestration-v2/testkit/fixtures/thread_rollback/claude_output.ts
src/orchestration-v2/testkit/fixtures/thread_rollback/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/thread_rollback/codex_output.ts
src/orchestration-v2/testkit/fixtures/thread_rollback/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/thread_rollback/input.ts
src/orchestration-v2/testkit/fixtures/thread_rollback/pi_output.ts
src/orchestration-v2/testkit/fixtures/thread_rollback_after_restart/codex_output.ts
src/orchestration-v2/testkit/fixtures/thread_rollback_after_restart/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/thread_rollback_after_restart/input.ts
src/orchestration-v2/testkit/fixtures/thread_rollback_after_stop/input.ts
src/orchestration-v2/testkit/fixtures/thread_rollback_after_stop/pi_output.ts
src/orchestration-v2/testkit/fixtures/thread_rollback_to_stopped_turn/codex_output.ts
src/orchestration-v2/testkit/fixtures/thread_rollback_to_stopped_turn/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/thread_rollback_to_stopped_turn/input.ts
src/orchestration-v2/testkit/fixtures/todo_list/codex_output.ts
src/orchestration-v2/testkit/fixtures/todo_list/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/todo_list/cursor_output.ts
src/orchestration-v2/testkit/fixtures/todo_list/grok_output.ts
src/orchestration-v2/testkit/fixtures/todo_list/input.ts
src/orchestration-v2/testkit/fixtures/tool_call_denied_write/claude_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_denied_write/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/tool_call_denied_write/fx_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_denied_write/input.ts
src/orchestration-v2/testkit/fixtures/tool_call_read_only/claude_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_read_only/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/tool_call_read_only/cursor_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_read_only/input.ts
src/orchestration-v2/testkit/fixtures/tool_call_read_only_on_request/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/tool_call_read_only_on_request/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/tool_call_read_only_on_request/fx_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_read_only_on_request/input.ts
src/orchestration-v2/testkit/fixtures/tool_call_read_only_on_request/output.ts
src/orchestration-v2/testkit/fixtures/tool_call_restricted_granular/claude_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_restricted_granular/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/tool_call_restricted_granular/codex_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_restricted_granular/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/tool_call_restricted_granular/input.ts
src/orchestration-v2/testkit/fixtures/tool_call_workspace_never/claude_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_workspace_never/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/tool_call_workspace_never/codex_output.ts
src/orchestration-v2/testkit/fixtures/tool_call_workspace_never/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/tool_call_workspace_never/input.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt/claude_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/turn_interrupt/codex_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/turn_interrupt/input.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt/muse_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/claude_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/codex_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/cursor_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/fx_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/input.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/kiro_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_mid_tool/pi_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_restart/claude_output.ts
src/orchestration-v2/testkit/fixtures/turn_interrupt_restart/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/turn_interrupt_restart/input.ts
src/orchestration-v2/testkit/fixtures/usage_limit/claude_output.ts
src/orchestration-v2/testkit/fixtures/usage_limit/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/web_search/claude_output.ts
src/orchestration-v2/testkit/fixtures/web_search/claude_transcript.ndjson
src/orchestration-v2/testkit/fixtures/web_search/codex_output.ts
src/orchestration-v2/testkit/fixtures/web_search/codex_transcript.ndjson
src/orchestration-v2/testkit/fixtures/web_search/input.ts
src/orchestration-v2/threadHistoryPaging.ts
src/orchestration-v2/toolOutputImageBytes.ts
src/orchestration-v2/unknownField.ts
src/orchestration-v2/workflowAgentAnswers.ts
src/orchestration-v2/workflowAgentTranscript.ts
src/orchestration-v2/workflowFileRead.ts
src/os-jank.ts
src/peer/PeerForwarding.ts
src/peer/PeerLinkRequests.ts
src/peer/PeerLinks.ts
src/peer/PeerMcpClient.ts
src/peer/RemoteDelegation.ts
src/persistence/AuthConnectDevices.ts
src/persistence/AuthPairingLinks.ts
src/persistence/AuthSessions.ts
src/persistence/DatabaseMigrationProgress.ts
src/persistence/Errors.ts
src/persistence/IssueTrackerBindings.ts
src/persistence/Migrations.ts
src/persistence/Migrations/001_OrchestrationEvents.ts
src/persistence/Migrations/002_OrchestrationCommandReceipts.ts
src/persistence/Migrations/003_CheckpointDiffBlobs.ts
src/persistence/Migrations/004_ProviderSessionRuntime.ts
src/persistence/Migrations/005_Projections.ts
src/persistence/Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts
src/persistence/Migrations/007_ProjectionThreadMessageAttachments.ts
src/persistence/Migrations/008_ProjectionThreadActivitySequence.ts
src/persistence/Migrations/009_ProviderSessionRuntimeMode.ts
src/persistence/Migrations/010_ProjectionThreadsRuntimeMode.ts
src/persistence/Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts
src/persistence/Migrations/012_ProjectionThreadsInteractionMode.ts
src/persistence/Migrations/013_ProjectionThreadProposedPlans.ts
src/persistence/Migrations/014_ProjectionThreadProposedPlanImplementation.ts
src/persistence/Migrations/015_ProjectionTurnsSourceProposedPlan.ts
src/persistence/Migrations/016_CanonicalizeModelSelections.ts
src/persistence/Migrations/017_ProjectionThreadsArchivedAt.ts
src/persistence/Migrations/018_ProjectionThreadsArchivedAtIndex.ts
src/persistence/Migrations/019_ProjectionSnapshotLookupIndexes.ts
src/persistence/Migrations/020_AuthAccessManagement.ts
src/persistence/Migrations/021_AuthSessionClientMetadata.ts
src/persistence/Migrations/022_AuthSessionLastConnectedAt.ts
src/persistence/Migrations/023_ProjectionThreadShellSummary.ts
src/persistence/Migrations/024_BackfillProjectionThreadShellSummary.ts
src/persistence/Migrations/025_CleanupInvalidProjectionPendingApprovals.ts
src/persistence/Migrations/026_CanonicalizeModelSelectionOptions.ts
src/persistence/Migrations/027_ProviderSessionRuntimeInstanceId.ts
src/persistence/Migrations/028_ProjectionThreadSessionInstanceId.ts
src/persistence/Migrations/029_ProjectionThreadDetailOrderingIndexes.ts
src/persistence/Migrations/030_ProjectionThreadShellArchiveIndexes.ts
src/persistence/Migrations/031_AuthAuthorizationScopes.ts
src/persistence/Migrations/032_AuthPairingProofKeyThumbprint.ts
src/persistence/Migrations/033_ProjectionThreadsSettled.ts
src/persistence/Migrations/034_ProjectionThreadsSnoozed.ts
src/persistence/Migrations/035_ProjectionThreadTitleRegeneration.ts
src/persistence/Migrations/036_ProjectionThreadsPinned.ts
src/persistence/Migrations/037_ProjectionTurnsKeysetIndex.ts
src/persistence/Migrations/038_ProjectionThreadsPinOrderKey.ts
src/persistence/Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts
src/persistence/Migrations/040_ProjectionProjectFaviconPath.ts
src/persistence/Migrations/041_AuthSessionClientConnection.ts
src/persistence/Migrations/042_ProjectionThreadLinkedPullRequest.ts
src/persistence/Migrations/043_ProjectionThreadsUnsettledAt.ts
src/persistence/Migrations/044_ClearAutomaticProjectModelDefaults.ts
src/persistence/Migrations/045_ProjectionProjectsAutoPull.ts
src/persistence/Migrations/046_RepairAutomaticSettlementTimestamps.ts
src/persistence/Migrations/047_ProjectionProjectIcon.ts
src/persistence/Migrations/048_ProjectionThreadBranchPullRequest.ts
src/persistence/Migrations/049_ProjectionThreadsActiveOrderKey.ts
src/persistence/Migrations/050_ProjectionThreadPullRequests.ts
src/persistence/Migrations/051_ProjectionThreadMessageContext.ts
src/persistence/Migrations/052_ProjectionThreadTitleState.ts
src/persistence/Migrations/053_PullRequestFilesViewed.ts
src/persistence/Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts
src/persistence/Migrations/055_OrchestrationV2.ts
src/persistence/Migrations/056_RemoveRedundantProjectionIndexes.ts
src/persistence/Migrations/057_ScheduledTaskWebhooks.ts
src/persistence/Migrations/058_WebhookRelayDeliveries.ts
src/persistence/Migrations/059_McpAppModelContext.ts
src/persistence/Migrations/060_ThreadSnapshotWindowIndexes.ts
src/persistence/Migrations/061_PullRequestReviewGuides.ts
src/persistence/Migrations/062_ThreadFailureLookupIndex.ts
src/persistence/Migrations/063_DropUnusedV1Projections.ts
src/persistence/Migrations/064_CanonicalizeThreadPullRequestLinks.ts
src/persistence/Migrations/065_CodexUsageNativeTurnIndex.ts
src/persistence/Migrations/066_RepairClientSettlementTimestamps.ts
src/persistence/Migrations/067_WebhookDedupe.ts
src/persistence/Migrations/068_ShellStopRequestIndex.ts
src/persistence/Migrations/069_ThreadMessageSearch.ts
src/persistence/Migrations/070_PeerLinks.ts
src/persistence/Migrations/071_PeerLinkFence.ts
src/persistence/Migrations/072_WaitingLinkRequestIndex.ts
src/persistence/Migrations/073_ActiveTurnItemIndexes.ts
src/persistence/Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts
src/persistence/Migrations/075_SubagentDeliveryState.ts
src/persistence/Migrations/076_ProjectionProjectsPinArchive.ts
src/persistence/Migrations/077_RepairBooleanSettledOverride.ts
src/persistence/Migrations/078_DropOrchestrationEventCorrelationIndex.ts
src/persistence/Migrations/079_DelegatedRecoveryIndexes.ts
src/persistence/Migrations/080_ScheduledTaskThreadMode.ts
src/persistence/Migrations/081_ProjectionMessageSearchText.ts
src/persistence/Migrations/082_TurnItemConversationIndex.ts
src/persistence/Migrations/083_CommandReadIndexes.ts
src/persistence/Migrations/084_LastExecutedRunIndex.ts
src/persistence/Migrations/085_TurnItemCounts.ts
src/persistence/Migrations/086_QueuedTurnInputIndex.ts
src/persistence/Migrations/087_ProjectionProjectsCustomTitle.ts
src/persistence/Migrations/088_TurnItemTypeStatusIndex.ts
src/persistence/Migrations/089_ShellThreadReadIndexes.ts
src/persistence/Migrations/090_AuthConnectDevices.ts
src/persistence/Migrations/091_AuthConnectDeniedRequests.ts
src/persistence/Migrations/092_QueuedTurnInputIndexJsonValid.ts
src/persistence/Migrations/093_ProviderTurnAttemptIndex.ts
src/persistence/Migrations/094_TurnItemMessageOrdinalIndex.ts
src/persistence/Migrations/095_TurnItemInlineWorkOutput.ts
src/persistence/Migrations/096_RepairStaleTitleRegeneration.ts
src/persistence/Migrations/097_IssueTrackerBindings.ts
src/persistence/Migrations/098_ActiveShellIndexIndexes.ts
src/persistence/Migrations/099_BackgroundRecoveryIndexes.ts
src/persistence/Migrations/100_TurnStartReadIndexes.ts
src/persistence/Migrations/101_DelegatedTaskReadIndexes.ts
src/persistence/Migrations/102_ThreadItemCounts.ts
src/persistence/Migrations/103_IssueTrackerAdditionalScopes.ts
src/persistence/Migrations/104_ProjectionProjectsTrackedFolders.ts
src/persistence/Migrations/105_TaskFolders.ts
src/persistence/Migrations/106_WorktreePathKeyIndex.ts
src/persistence/Migrations/107_DeferredSlashCommandIndex.ts
src/persistence/Migrations/108_AgentFeedback.ts
src/persistence/Migrations/109_IssueTrackerAccounts.ts
src/persistence/Migrations/110_Workflows.ts
src/persistence/Migrations/111_SupersededRunAttemptIndex.ts
src/persistence/Migrations/112_LayoutCommandApprovals.ts
src/persistence/Migrations/113_WorkflowSkippedRuns.ts
src/persistence/Migrations/114_WorkflowRunIndexes.ts
src/persistence/Migrations/115_WorkflowRunTags.ts
src/persistence/Migrations/116_ForkHistoryMembership.ts
src/persistence/Migrations/117_WorkflowMailSender.ts
src/persistence/Migrations/118_WorkflowPools.ts
src/persistence/Migrations/119_WorkflowRunSubject.ts
src/persistence/Migrations/OrchestrationV2/ApplicationEventSequenceIndexes.ts
src/persistence/Migrations/OrchestrationV2/ApplicationEventSource.ts
src/persistence/Migrations/OrchestrationV2/EffectCancellation.ts
src/persistence/Migrations/OrchestrationV2/Foundation.ts
src/persistence/Migrations/OrchestrationV2/LegacyV1ImportState.ts
src/persistence/Migrations/OrchestrationV2/ProviderSessionBindings.ts
src/persistence/Migrations/OrchestrationV2/RecoveryIndexes.ts
src/persistence/Migrations/OrchestrationV2/ScheduledTasks.ts
src/persistence/Migrations/OrchestrationV2/ShellIndexes.ts
src/persistence/Migrations/OrchestrationV2/Subagents.ts
src/persistence/Migrations/OrchestrationV2/ThreadLaunchWorkflows.ts
src/persistence/Migrations/legacyThreadPullRequestKey.ts
src/persistence/OrchestrationCommandReceipts.ts
src/persistence/OrchestrationEventStore.ts
src/persistence/ProviderSessionRuntime.ts
src/persistence/PullRequestFilesViewed.ts
src/persistence/Sqlite.ts
src/persistence/databaseMigrationHead.ts
src/persistence/initializeV2Database.ts
src/persistence/reconcileV2PreviewMigration.ts
src/persistence/testkit/SqliteRouting.ts
src/policy/ManagedPolicy.ts
src/policy/managedLimits.ts
src/policy/managedProviders.ts
src/policy/managedSettings.ts
src/policy/managedUpdates.ts
src/preview/Manager.ts
src/preview/PortScanner.ts
src/preview/PreviewAgentActivity.ts
src/preview/PreviewBrowser.ts
src/preview/PreviewBrowserHost.ts
src/process/NonBlockingSpawner.ts
src/process/ProcessLauncher.ts
src/process/SpawnWorker.ts
src/process/providerProcesses.ts
src/process/windowsTcpListeners.ts
src/processRunner.ts
src/project/AgentSessionImporter.ts
src/project/AgentSessionJson.ts
src/project/AgentSessionScanner.ts
src/project/ManagedProjectFolders.ts
src/project/ProjectCloneTracker.ts
src/project/ProjectEnrichmentService.ts
src/project/ProjectFaviconResolver.ts
src/project/ProjectService.ts
src/project/ProjectSetupScriptRunner.ts
src/project/RepositoryIdentityResolver.ts
src/project/ScratchThreadPromotion.ts
src/project/T3ProjectFileLoader.ts
src/project/WorktreeSetupTracker.ts
src/project/gitCloneProgress.ts
src/project/worktreeContainer.ts
src/provider/AntigravityAuth.ts
src/provider/AntigravityInstallation.ts
src/provider/AntigravityProvider.ts
src/provider/ClaudeCapabilitiesProbe.test.ts
src/provider/ClaudeCodeModelRoutes.test.ts
src/provider/ClaudeCodeModelRoutes.ts
src/provider/ClaudeModelCatalog.test.ts
src/provider/ClaudeModelCatalog.testFixtures.ts
src/provider/ClaudeModelCatalog.ts
src/provider/ClaudeModelManifest.ts
src/provider/ClaudeProvider.ts
src/provider/ClaudeTurnTokenUsage.ts
src/provider/CodexAuthCallbackPage.ts
src/provider/CodexChatGptAuth.test.ts
src/provider/CodexChatGptAuth.ts
src/provider/CodexChatGptHandoff.ts
src/provider/CodexChatGptModels.test.ts
src/provider/CodexChatGptModels.ts
src/provider/CodexChatGptSessionLock.test.ts
src/provider/CodexChatGptSessionLock.ts
src/provider/CodexDeveloperInstructions.test.ts
src/provider/CodexDeveloperInstructions.ts
src/provider/CodexInstallation.test.ts
src/provider/CodexInstallation.ts
src/provider/CodexManagedErrors.test.ts
src/provider/CodexManagedErrors.ts
src/provider/CodexManagedHome.ts
src/provider/CodexManagedRuntime.test.ts
src/provider/CodexManagedRuntime.ts
src/provider/CodexManagedTokenBroker.ts
src/provider/CodexManagedTokenProtocol.ts
src/provider/CodexMcpElicitation.test.ts
src/provider/CodexMcpElicitation.ts
src/provider/CodexProvider.test.ts
src/provider/CodexProvider.ts
src/provider/CodexThreadRevert.test.ts
src/provider/CodexThreadRevert.ts
src/provider/CodexToolPresentation.ts
src/provider/CodexTurnTokenUsage.ts
src/provider/DocumentText.ts
src/provider/Drivers/AntigravityDriver.ts
src/provider/Drivers/AntigravitySkills.ts
src/provider/Drivers/AntigravityUsage.ts
src/provider/Drivers/ClaudeDriver.ts
src/provider/Drivers/ClaudeExecutable.test.ts
src/provider/Drivers/ClaudeExecutable.ts
src/provider/Drivers/ClaudeHome.test.ts
src/provider/Drivers/ClaudeHome.ts
src/provider/Drivers/ClaudeMaintenance.test.ts
src/provider/Drivers/ClaudeMaintenance.ts
src/provider/Drivers/ClaudeSkillDispatch.test.ts
src/provider/Drivers/ClaudeSkillDispatch.ts
src/provider/Drivers/ClaudeSkills.test.ts
src/provider/Drivers/ClaudeSkills.ts
src/provider/Drivers/CodexDriver.test.ts
src/provider/Drivers/CodexDriver.ts
src/provider/Drivers/CodexHomeLayout.test.ts
src/provider/Drivers/CodexHomeLayout.ts
src/provider/Drivers/CodexManagedProvider.ts
src/provider/Drivers/antigravityUsageReader.ts
src/provider/Drivers/claudeUsage.ts
src/provider/Drivers/codexUsage.test.ts
src/provider/Drivers/codexUsage.ts
src/provider/Errors.ts
src/provider/EventNdjsonLogger.ts
src/provider/ModelManifest.ts
src/provider/ProjectSettingsOverrideSweep.ts
src/provider/ProviderAuthService.ts
src/provider/ProviderCredentialStore.ts
src/provider/ProviderHostLive.ts
src/provider/ProviderInstallationGate.ts
src/provider/ProviderInstanceRegistry.ts
src/provider/ProviderInstanceRegistryHydration.ts
src/provider/ProviderInstanceRegistryMutator.ts
src/provider/ProviderOrchestrationAdapterInfrastructure.ts
src/provider/ProviderRegistry.ts
src/provider/acp/AntigravityAcpSupport.ts
src/provider/acp/AntigravityChildWork.ts
src/provider/acp/AntigravityClientFiles.ts
src/provider/acp/AntigravityEditLocation.ts
src/provider/acp/AntigravityProfilePaths.ts
src/provider/acp/AntigravityProtocol.ts
src/provider/acp/AntigravitySessionFiles.ts
src/provider/acp/AntigravityTurnOutcome.ts
src/provider/antigravityAuthSupport.ts
src/provider/antigravityCallback.ts
src/provider/antigravityCliRelease.ts
src/provider/builtInDrivers.ts
src/provider/builtInProviderCatalog.ts
src/provider/claudeResetCredits.test.ts
src/provider/claudeResetCredits.ts
src/provider/claudeUsageLimits.test.ts
src/provider/claudeUsageLimits.ts
src/provider/codexLaunchArgs.test.ts
src/provider/codexLaunchArgs.ts
src/provider/codexModelCatalog.test.ts
src/provider/codexModelCatalog.ts
src/provider/codexUsageLimits.test.ts
src/provider/codexUsageLimits.ts
src/provider/managedRelease.ts
src/provider/model-manifest.json
src/provider/providerCompatibility.ts
src/provider/providerStatusCache.ts
src/provider/resetCreditCoordinator.ts
src/provider/testFixtures/codexCollabMockPeer.mjs
src/provider/testFixtures/codexCollabMockPeer.sh
src/provider/testFixtures/codexMultiAgentWire.json
src/provider/unavailableProviderSnapshot.ts
src/pullRequest/PullRequestProviderRegistry.ts
src/pullRequest/PullRequestReadCache.ts
src/pullRequest/PullRequestService.ts
src/pullRequest/pullRequestChangeBreakdown.ts
src/pullRequest/pullRequestViewedFiles.ts
src/requestUrl.ts
src/resourceTelemetry/DesktopTelemetryReceiver.ts
src/resourceTelemetry/HostResources.ts
src/resourceTelemetry/NativeTelemetryClient.ts
src/resourceTelemetry/ResourceAttribution.ts
src/resourceTelemetry/ResourceMonitorBinary.ts
src/rpcInitialItems.ts
src/scheduledTasks/Schedule.ts
src/scheduledTasks/ScheduledTaskService.ts
src/scheduledTasks/webhookDedupe.ts
src/scheduledTasks/webhookFilter.ts
src/scheduledTasks/webhookTemplate.ts
src/scheduledTasks/webhookUrlToken.ts
src/scheduledTasks/webhookVerification.ts
src/scheduling/DueHint.ts
src/scheduling/Scheduler.ts
src/secrets/SecretRequests.ts
src/secrets/SecretResolver.ts
src/secrets/secretProviderDefinitions.ts
src/secrets/settingsSecretValue.ts
src/serverActivation.ts
src/serverLifecycleEvents.ts
src/serverOwnership.ts
src/serverRuntimeState.ts
src/serverSettings.ts
src/serviceLauncher.ts
src/settingsSecrets.ts
src/socketHeartbeat.ts
src/sourceControl/ServerSourceControlHost.ts
src/sourceControl/SourceControlProviderRegistry.ts
src/sourceControl/SourceControlRepositoryService.ts
src/sourceControl/builtInDrivers.ts
src/sourceControl/sourceControlDefinitions.ts
src/sourceControl/sourceControlHostSecrets.ts
src/sourceControl/threadPullRequests.ts
src/speech/platform.ts
src/startupAccess.ts
src/telemetry/AnalyticsService.ts
src/telemetry/Identify.ts
src/telemetry/ProviderDimensions.ts
src/telemetry/ProviderUsageAnalytics.ts
src/terminal/Manager.ts
src/terminal/OutputProtocol.ts
src/testUtils/processProbe.ts
src/textGeneration/AntigravityTextGeneration.ts
src/textGeneration/ClaudeTextGeneration.ts
src/textGeneration/CodexTextGeneration.test.ts
src/textGeneration/CodexTextGeneration.ts
src/textGeneration/TextGeneration.ts
src/textGeneration/TextGenerationPresets.ts
src/textGeneration/TextGenerators.ts
src/textGeneration/ThreadTitleLinks.ts
src/textGeneration/textGeneratorDrivers.ts
src/usage/CodexUsageHistory.ts
src/usage/UsageLimitSources.ts
src/usage/cliproxyApi.ts
src/utils/subscribeBeforeSnapshot.ts
src/vcs/CheckoutCloner.ts
src/vcs/GitVcsDriver.ts
src/vcs/GitVcsDriverCore.ts
src/vcs/VcsAutomaticFetchInterval.ts
src/vcs/VcsDriver.ts
src/vcs/VcsDriverRegistry.ts
src/vcs/VcsProcess.ts
src/vcs/VcsProjectConfig.ts
src/vcs/VcsStatusBroadcaster.ts
src/vcs/checkpointCaptureIndex.ts
src/vcs/gitIndexStat.ts
src/vcs/removeEmptyDirectory.ts
src/vcs/worktreeCheckoutCache.ts
src/vcs/worktreeRemoval.ts
src/watchDirectoryReplacements.ts
src/workflows/WorkflowAgentLinks.ts
src/workflows/WorkflowAgentThreads.ts
src/workflows/WorkflowAgents.ts
src/workflows/WorkflowEngine.ts
src/workflows/WorkflowForge.ts
src/workflows/WorkflowRuntime.ts
src/workflows/WorkflowStore.ts
src/workflows/Workflows.ts
src/workflows/api.ts
src/workflows/forgeApi.ts
src/workflows/options.ts
src/workflows/runReferences.ts
src/workflows/stepServices.ts
src/workflows/triggers.ts
src/workflows/workflow.ts
src/workflows/workflowAgent.ts
src/workspace/IgnorePatterns.ts
src/workspace/KnownWorkspaces.ts
src/workspace/LayoutCommandApprovals.ts
src/workspace/TaskFolderStore.ts
src/workspace/TaskFolders.ts
src/workspace/WorkspaceEntries.ts
src/workspace/WorkspaceFolders.ts
src/workspace/WorkspacePaths.ts
src/workspace/WorkspaceSearchIndex.ts
src/workspace/restoreMissingWorktree.ts
src/workspace/workspaceLease.ts
src/worktreesDirectory.ts
src/zipArchive.ts
tsconfig.json
```

</details>

### The Codex lift (at `d51d8c47`)

Same method and tree as Claude's; only files the tree lacked were copied, 50
(26 source files and 24 transcripts), each byte for byte from `d51d8c47`.
Everything else the Codex closure reaches (the orchestrator, persistence, the
other drivers' fixtures' scenario code, and Codex's own `CodexDriver.ts`,
`CodexAdapterV2.ts`, `CodexProvider.ts`, `codexLaunchArgs.ts`,
`codexUsageLimits.ts`, `codexModelCatalog.ts`, `codexModelOptions.ts`, the
`codex_output.ts` fixtures and the rest) was already there, pulled in by the
Claude closure. The `./server` closure (`CodexDriver.ts` and
`CodexAdapterV2.ts`) is 211 files, all already lifted.

Seeds (paths under `src/`): every file whose name starts with `Codex` or
`codex` under `src/` (75 files, with the `codex_output.ts` scenario
outputs), `orchestration-v2/testkit/fixtures/index.ts`, and the Codex
fixtures it names; not `scripts/record-codex-app-server-replay-fixture.ts`,
`scripts/codexReplayRecordingRecords.ts` or the migration
`persistence/Migrations/065_CodexUsageNativeTurnIndex.ts` (already lifted),
which no test imports. The copied source files:

- Tests (20): `codexModelOptions.test.ts`; in `orchestration-v2/`
  `Adapters/CodexAdapterV2.test.ts` and
  `testkit/CodexReplayFixtures.integration.test.ts`; in `provider/`
  `CodexChatGptAuth`, `CodexChatGptModels`, `CodexChatGptSessionLock`,
  `CodexDeveloperInstructions`, `CodexInstallation`, `CodexManagedErrors`,
  `CodexManagedRuntime`, `CodexMcpElicitation`, `CodexProvider`,
  `CodexThreadRevert`, `codexLaunchArgs`, `codexModelCatalog`,
  `codexUsageLimits`; in `provider/Drivers/` `CodexDriver`,
  `CodexHomeLayout`, `codexUsage`; `textGeneration/CodexTextGeneration.test.ts`.
- `orchestration-v2/Adapters/CodexAdapterV2.testkit.ts` (the `./testing`
  entry), `provider/CodexChatGptHandoff.ts` (imported by
  `CodexChatGptAuth.test.ts`), `testUtils/processProbe.ts` (imported by
  `CodexAdapterV2.test.ts`), and the three fixtures
  `provider/testFixtures/codexCollabMockPeer.mjs`, `.sh` and
  `codexMultiAgentWire.json`, which the tests run by path.
- 24 `codex_transcript.ndjson` under `orchestration-v2/testkit/fixtures/`:
  every one `fixtures/index.ts` names for the `codex` driver. The other
  drivers' transcripts it names, and the transcripts only t3's other
  orchestrator tests read, are not copied (no lifted test reads them).

The closure added no dependency: every package the 26 files import
(`effect`, `@effect/vitest`, `yaml`, `diff`, `proper-lockfile`, `ffi-rs`,
the copied packages, `effect-codex-app-server` among them) was already in
`apps/server/package.json`. The lifted tree is now 806 files (827 after the orchestration lift, below).

### The orchestration lift (at `d51d8c47`)

Same method and tree. `ProviderEventIngestor.ts`, `ProviderCommitBatch.ts`,
`RunExecutionService.ts`, `ProviderSessionManager.ts`, `assistantStreaming.ts`,
`EventSink.ts`, `EventStore.ts`, `ProjectionStore.ts` (the server's reducer)
and the testkit (`ProviderReplayHarness.ts`, `OrchestratorScenario.ts`,
`ProviderReplayFixtures.ts`, `fixtures/`) were already there, in the Claude
closure. The seeds were their tests and the other ingestion and projection
tests; the 21 files the tree lacked (all source, no transcript or other data
file) were copied, each byte for byte from `d51d8c47`:

- Tests (15), in `orchestration-v2/`: `EventSink`, `ProjectionControlReads`,
  `ProjectionMaintenance`, `ProjectionRecovery`, `ProjectionSettlement`,
  `ProjectionStore`, `ProviderCommitBatch`, `ProviderEventIngestor`,
  `ProviderSessionManager`, `RunExecutionService`, `SubagentProjection`,
  `ThreadLiveEventCoalescer`, `WireProjection` and `assistantStreaming`
  (`.test.ts`), and `testkit/ProviderReplayHarness.test.ts`.
- Imported by them (6): `orchestration-v2/ProjectionMaintenance.ts`,
  `ThreadLiveEventCoalescer.ts`, `ThreadStream.ts`,
  `UsageLimitRecoveryWorker.ts`, `testkit/ProjectionReplay.ts` (the testkit's
  projection verifier, exported by `./testing`) and
  `persistence/testkit/SqliteRouting.ts`.

The closure added no dependency (every package imported was already in
`apps/server/package.json`), and Consola's own packages' lockfile entries are
unchanged: the only `pnpm-lock.yaml` change is the new
`vendor/t3code/packages/server-orchestration` importer. The lifted tree is now
827 files.

### The host runtime lift (at `d51d8c47`)

For `@consola/host`'s thread runtime (Task 6), which composes t3's production
orchestration (`orchestration-v2/runtimeLayer.ts`) the way t3's `server.ts`
does. Same method and tree. Seed: `src/orchestration-v2/runtimeLayer.ts`. Its
closure of relative imports is 458 files at `d51d8c47`; the tree lacked 15,
all source, each copied byte for byte (compared with `cmp` after copying):

- `orchestration-v2/runtimeLayer.ts`, `orchestration-v2/WorktreeBranchSync.ts`
- `guest/GuestShareService.ts`, `guest/guestAttachments.ts`, `guest/guestView.ts`
- `mcpApps/McpAppRequests.ts`, `mcpApps/McpSignIn.ts`
- `persistence/ProviderSessionRuntime.ts`
- `project/AgentSessionImporter.ts`, `project/AgentSessionJson.ts`,
  `project/AgentSessionScanner.ts`, `project/ScratchThreadPromotion.ts`
- `auth/PayloadSigner.ts`, `cloud/ManagedEndpointRuntime.ts`,
  `cloud/RelayClientLedger.ts`

None of them is `src/bin.ts`, `server.ts`, `ws.ts` or an `http*` module.
`project/AgentSessionJson.ts` imports `stream-chain` and `stream-json`, which
the lifted server did not need before; both join `apps/server/package.json`
at the versions t3's lockfile resolves for its `apps/server` importer
(`stream-chain` 4.2.5, `stream-json` 3.7.0). The only `pnpm-lock.yaml` change
is those two entries under the `t3` importer and their two packages; Consola's
own packages resolve as before. The lifted tree is now 842 files.

### The host RPC server lift

For `@consola/host`'s WebSocket server (Task 7), which serves a slice of t3's
`WsRpcGroup` with Effect's RPC server, as t3's `ws.ts` does. `ws.ts` itself is
not lifted (it is t3's whole RPC server, reaching its HTTP server and product
services); the host writes its own handlers and reuses the helpers `ws.ts`
calls for them. Every one of those was already in the tree but one, copied byte
for byte (compared with `cmp` after copying):

- `rpcInitialItems.ts`: the initial items of a subscription (a snapshot, a
  replay) as a stream that releases them once delivered. It imports only
  `effect`.

The helpers already here that the host's handlers call:
`orchestration-v2/WireProjection.ts` (`projectThreadProjectionForWire`,
`threadStreamEventItem`, `makeLiveBodyDeduper`),
`orchestration-v2/ThreadLiveEventCoalescer.ts`,
`orchestration-v2/ThreadStream.ts` (`decideThreadResume`),
`orchestration-v2/ThreadManagementService.ts` (`withCreationProvenance`),
`terminal/OutputProtocol.ts` (`withOutputWindow`), `serverSettings.ts`
(`redactServerSettingsForClient`) and `orchestration-v2/UserFacingErrors.ts`
(`userFacingDispatchErrorMessage`). The lifted tree is now 843 files.

The last copy lifted one more, for the same server: `socketHeartbeat.ts`
(`withSocketHeartbeat`, a frame every 20 seconds, so a reverse proxy does not
close an idle socket), which t3's `/ws` route now wraps every socket in. It
imports only `effect`, and it is the one lifted file no seed reaches through
an import: `ws.ts` is its only importer.

`ws.ts` keeps some small helpers to itself (not exported, and `ws.ts` is not
lifted), so `packages/host/src/adapters/rpcServer.ts` reproduces them, each
marked with its `ws.ts` lines. The last copy diffed these ranges of the new
`ws.ts` against the host's copies; the lines are `c1bc3845`'s (`d51d8c47`'s in
brackets):

| `ws.ts` lines | What | In the host |
| --- | --- | --- |
| 497-515 (484-502) | `withoutWorkspaceSnapshots` | less its on-demand machine-catalog branches; unchanged |
| 517-538 (504-525) | `withProviderStatusDeltas` | the same accumulation, as a function of the stream; unchanged |
| 732 (719) | `PROVIDER_STATUS_DEBOUNCE_MS` (200) | `PROVIDER_STATUS_DEBOUNCE`; unchanged |
| 814-819 (801-806) | `hasCompatibleOrchestrationProtocol` | verbatim; unchanged |
| 821-827 (808-811) | `readSettingsClient` | verbatim; it now also reads `httpUsageLimitSources` |
| 3829-3833 (3676-3680) | `WS_RPC_SERVER_OPTIONS` | the same values; unchanged |
| 3858-3865 (3704-3711) | the `426` answer to an incompatible protocol | the same body; unchanged |
| 3974-3988 (3814-3827) | splitting large frames for a client that asks, and t3's heartbeat on every socket | the same wrapping; the heartbeat is new |

Since 42.17 (CON-185) these are plain host code: the host imports nothing of
this copy and edits its own code freely, so `rpcServer.ts` names them after
`ws.ts` without its lines, and this table records what they were diffed against
at the last copy.

The handlers themselves follow these `ws.ts` handlers, written as host glue
over the helpers above (re-read for the last copy; lines at `c1bc3845`):
`subscribeOrchestrationV2Thread` (930-1165; a replay after a deletion now
starts at it), `subscribeOrchestrationV2Shell` (1167-1456, for one thread:
`packages/host/src/adapters/hostShell.ts`, over the lifted
`orchestration-v2/ShellStream.ts`), `loadServerConfig` (1877-1984; t3's
`featureFlags` and `relayTracingAllowed` are new, and the host sends neither),
`orchestration.dispatchCommand` (2058-2112), `orchestration.subscribeShell`
(2392-2393), `orchestration.subscribeThread` (2394-2400),
`orchestration.subscribeCommandOutput` (2401-2406), `server.probe`
(2483-2484; it now answers `serverTime`), `server.refreshProviders`
(2602-2708; `limitsOnly` is new), `subscribeServerConfig` (3563-3733; host
pressure is new, and the host composes none) and the `/ws` route
(3851-4010).

### The host's HTTP calls (Task 9)

For `@consola/agent-ui`, `packages/host/src/adapters/hostHttp.ts` answers the
three HTTP calls t3's client-runtime makes before it opens a bearer backend's
socket, and its session read. One more file is lifted for it, byte for byte
(`cmp` after copying), so the tree is now 844 files by the count above:

- `httpCors.ts`: t3's browser API CORS lists
  (`browserApiCorsAllowedMethods`, `browserApiCorsAllowedHeaders`). It imports
  only `@t3tools/contracts` (since 42.2, the one name it reads,
  `ORCHESTRATION_PROTOCOL_HEADER`, from `@consola/conversation`).

The host's answers follow these t3 handlers (lines at `c1bc3845`, re-read for
the last copy): `http.ts` `layerBrowserApiCors` (315-340, the packaged default:
any origin, no credentials) and `layerServerEnvironmentHttpApi` `"descriptor"`
(395-408); `auth/http.ts` `"session"` (295-327) and `"webSocketTicketFor"`
(485-497); `auth/EnvironmentAuth.ts` `getSessionState` (936-955) and
`issueWebSocketTicket` (1556-1577). Only `getSessionState` changed: it now
also answers the session's id (`sessionId`, optional), which the host, keeping
no sessions, leaves out. The responses and the refusal are t3's
schemas from `@t3tools/contracts` (`ExecutionEnvironmentDescriptor`,
`AuthWebSocketTicketResult`, `AuthSessionState` with `authScopeResponse`,
`EnvironmentAuthInvalidError`). Where the host differs: the ticket is the host's
own, random, in memory and good for one socket once
(`packages/host/src/session/adapters/socketTickets.ts`; the host keeps no
sessions), a
pass for another session is `invalid_credential` (t3's ticket call declares no
other refusal), and only the `rpc` ticket path is served.

Its two orchestration reads follow `orchestration-v2/http.ts`'s handlers
(unchanged at `c1bc3845`): `loadShellSnapshot` (86-106), `answerShellSnapshot`
(108-123) and `"shellSnapshot"` (188-200), for the session's shell alone; and
`"threadBoundedSnapshot"` (251-276), for the session's thread as one window that
holds all of it (no `getThreadSnapshotWindow` and no
`buildBoundedThreadProjection`: the host pages no history), shaped by the lifted
`ThreadStream.ts` `boundedSnapshotResponseFields`. The answers are t3's schemas
(`OrchestrationV2ShellHttpSnapshot`, `OrchestrationV2ShellResumable`,
`OrchestrationV2ThreadBoundedSnapshot`, `EnvironmentResourceNotFoundError`).

### Known runtime gaps

Paths the lifted code builds only at run time, which no import names, are not
followed. Three of them are code, and what needs them does not work here:

- **Text extraction from document attachments** (`__document-text`):
  `src/provider/DocumentText.ts`, which `ClaudeAdapterV2.ts` imports, starts
  t3's CLI entry as a child process,
  `new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url)`,
  with that subcommand.
- **The Cursor SDK worker** (`__cursor-sdk-worker`):
  `src/provider/ProviderOrchestrationAdapterInfrastructure.ts` starts the same
  entry, the same way.

- **The managed ChatGPT token helper** (`managed-chatgpt-token`, Codex):
  `src/cli/managedChatGptToken.ts`, started by `CodexManagedTokenBroker` the
  same way (`HostProcess.Arguments` is `[node, bin.ts]`). Consola never signs
  a CLI in (it runs the person's own `codex` with its own login), so the
  broker's managed accounts are not used here. One lifted test reaches it,
  the first below.

t3's `src/bin.ts` is not lifted: it is started by path, not imported, and
through `binMain.ts` → `binCli.ts` it is t3's whole CLI and HTTP server (the
Codex closure's `new URL("../bin.ts", …)` in `CodexManagedRuntime.test.ts`
would add about 295 more files to the lifted tree, and `node-pty`, `playwright-core`,
`undici` and `saxes` among new dependencies; this count is `d51d8c47`'s). Of the
lifted tests, only one reaches it, and it is
not run here: `CodexManagedRuntime.test.ts` "managed Codex primary account
shares home state without routing owned tokens through ambient CLI overrides"
(see "The lifted server's tests").

Also not followed, and optional where they are looked for: `src/config.ts`'s
`client` and `../../web/dist` (t3's web client build),
`src/resourceTelemetry/ResourceMonitorBinary.ts`'s `resource-monitor`
binary, and the transcripts `scripts/dev-replay-agent.ts` reads in t3's dev
mode (`devUrl`).

### The last copy of the lifted tree

The last copy (`c1bc3845`) walked every seed above at once: the Claude lift's,
`cli/sshHelper.ts`, the Codex lift's (every file under `src/` whose name starts
with `Codex` or `codex`, but its transcripts, and `fixtures/index.ts`), the
orchestration lift's 15 tests, the modules the entry packages re-export,
`orchestration-v2/runtimeLayer.ts`, `rpcInitialItems.ts`, `httpCors.ts` and
`socketHeartbeat.ts`. It follows what each lift followed: relative imports,
`new URL(…, import.meta.url)` and `vi.mock` paths; of the data files, only
Claude's and Codex's transcripts; never `src/bin.ts`. Run on `d51d8c47`, the
same walk gives the 844 files that copy had, exactly.

- 912 files: 70 new, 2 gone, the other 842 copied over the old ones.
- The 2 gone are `provider/antigravityUsageLimits.ts` (t3 dropped
  Antigravity's own usage read, and `@napi-rs/keyring` with it) and
  `vcs/checkpointUntrackedBlobs.ts`. No lifted file imports either any more.
- 69 of the new come through files already lifted, the orchestrator's graph
  above all: t3's workflows (`src/workflows/`, 16 files), its environment
  auth and pairing (`src/auth/`), issue tracking (`src/issue/`, which brings
  `@t3tools/issue-tracker-jira`), fourteen migrations (106 to 119), the
  `claude_auto_mode` and `claude_auto_mode_unavailable` scenarios, and the
  rest. The seventieth is `socketHeartbeat.ts`, for the host.
- The tests are the same 51 files, and the entry packages' selections still
  take each of them once (below).
- `character-entities` and `character-entities-legacy` join the manifest, and
  `@napi-rs/keyring` leaves it.

## The chat view: `@consola/agent-ui` (`packages/agent-ui`)

t3's chat lives in its web app (`apps/web`), not in a package. `packages/agent-ui`
copies the part of it that `apps/web/src/components/ChatView.tsx` needs, byte for
byte, into `packages/agent-ui/src/t3/` at the same `apps/web/src/`-relative paths,
and puts it behind one Consola component (`packages/agent-ui/AGENTS.md`).

**How the set was computed** (in the clone at `c1bc3845`, the last copy): start from
`components/ChatView.tsx` and the modules `AgentChat.tsx` imports from `~/`
(`hooks/useTheme.ts`, `connection/runtime.ts`, `i18n/I18nProvider.tsx`,
`i18n/runtime.ts`, `rpc/atomRegistry.ts`); follow every import, re-export, dynamic
`import()`, type-only import and `new URL("…", import.meta.url)` (TypeScript's
`preProcessFile`, any `?…` suffix such as `?url` or `?raw` dropped), resolving `~/` to
`apps/web/src/`; in CSS, follow `@import` and `url()`; stop at bare package names.
Every file reached under `apps/web/src` is copied, except Apple's device models
(below). Run on `d51d8c47`, the same walk gives that copy's files exactly. The closure
is 1,092 files: 640 `.ts`, 443 `.tsx`, one `.css` (`components/files/pdfViewer.css`),
five `.glb`, two `.wasm` and one `.woff2`; 258,736 lines of TypeScript and CSS in
`src/t3/` (with `index.css`). The largest parts: `components/chat` (294 files, 70,094
lines), `components/pullRequest` (82, 23,305), `components/files` (106, 22,981),
`components/settings` (28, 9,851), `components/ui` (50, 7,150), `lib`, `hooks`,
`state`, `terminal`, `browser` and `speech`. The closure reaches no `electron` and no
`node:` module.

**Copied besides the closure**, because the copied files need them to build or to look
like t3:

| Path in `packages/agent-ui` | From t3 | Why |
|---|---|---|
| `src/t3/index.css` | `apps/web/src/index.css` | t3's Tailwind entry and theme. `main.tsx` imports it, not `ChatView.tsx`; Consola's `src/styles.css` imports it. |
| `src/t3/vite-env.d.ts` | `apps/web/src/vite-env.d.ts` | The `import.meta.env` and `window.desktopBridge` types the copied files are checked against. |
| `src/t3/markdown/wordsWasm.d.ts` | same path | The type of `@pierre/words/wasm`, which `markdown/wordsHast.ts` imports; no import names the declaration itself. New at `c1bc3845`. |
| `src/t3/i18n/translations/*.json` (11) | same paths | The catalogs `initializeI18n.ts` loads with a template `import()` (one chunk per language, English never loaded), so the chat speaks the person's language as t3's does. `pl.json` is new at `c1bc3845`. |
| `src/t3/terminal/ghostty/fonts/LICENSE` | same path | The font's MIT notice, which travels with `SymbolsNerdFontMono-Regular.woff2`. |
| `src/gt.config.json` | `apps/web/gt.config.json` | `i18n/locales.ts` imports `../../gt.config.json`, which resolves here. |
| `src/t3-root/assets/prod/t3-black-web-apple-touch-180.png` | `assets/prod/t3-black-web-apple-touch-180.png` | `components/T3AppIcon.tsx` imports it as `../../../../assets/prod/…`, t3's repository root, which has no place in this package; `vite.config.ts` resolves that one specifier here. |
| `LICENSE` | `LICENSE` | t3's MIT notice, verbatim. |
| `deps/pierre-words-0.2.2-t3.4-7c04b7f1.tgz`, `deps/README.md` | `apps/web/deps/` | `@pierre/words`, t3's fork of Pierre's markdown renderer (Apache-2.0, with its `LICENSE.md` and `NOTICE.md`), which t3's chat renders markdown with since the last copy. t3 installs it from this tarball (`file:deps/…`), not from npm, and so does `package.json` here; the README says where it is built from. New at `c1bc3845`. |

The i18n files `AgentChat.tsx` mounts and starts (`i18n/I18nProvider.tsx`,
`i18n/runtime.ts`, and `i18n/initializeI18n.ts` through it), as t3's `AppRoot.tsx` and
`appInit.tsx` do, are seeds of the closure above: without them t3's `gt-react` hooks
throw.

**Not copied: Apple's device models.** `components/device/deviceModels.ts` imports five
3D models (`components/device/models/{iphone-duo,iphone-18-pro,iphone-18-pro-max,ipad-pro-13-m5,ipad-pro-13-m5-magic-keyboard}.glb`,
12 MB). t3's own `components/device/models/sources.json` names their author as Apple
Inc. and says "No open-source or redistribution license has been established." So
Consola does not redistribute them: they are left out of the copy, and
`packages/agent-ui/vite.config.ts` resolves those five imports to an empty URL (the
phone preview they draw is part of t3's in-app browser, which `AgentChat` does not
mount). The other 1,087 closure files are copied. `sources.json` still names Apple and
no licence at `c1bc3845`, so the five stay out.

So `src/t3/` holds 1,102 files: the 1,087 and the fifteen t3 files of the table that
live under it. No copied file differs from `c1bc3845`; none is listed under "Local
changes".

<details>
<summary>Every file under <code>packages/agent-ui/src/t3/</code> (1,102, from <code>apps/web/src/</code>)</summary>

```
appearanceFonts.ts
assets/assetUrls.ts
assets/longLivedAssetUrls.ts
assets/projectFaviconCache.ts
branding.logic.ts
branding.ts
browser/BrowserDeviceToolbar.tsx
browser/BrowserSurfaceSlot.tsx
browser/ScreenRotationIcon.tsx
browser/ServerBrowserSurface.tsx
browser/annotationTheme.ts
browser/browserDefaults.ts
browser/browserDeviceToolbarState.ts
browser/browserLinkTarget.ts
browser/browserPointerStore.ts
browser/browserRecording.ts
browser/browserSurfaceStore.ts
browser/browserTargetResolver.ts
browser/browserViewportActions.ts
browser/browserViewportLayout.ts
browser/openFileInPreview.ts
browser/previewRuntime.ts
browser/previewRuntimeTabId.ts
browser/recordingCompositor.ts
browser/serverPictureInPicture.ts
browser/useBrowserLayoutZoomFactor.ts
browser/useOpenInSystemBrowser.ts
browser/useOpenLink.ts
browser/webUrl.ts
browserFaviconLogic.ts
browserFaviconStore.ts
browserHistoryStore.ts
clientPersistenceStorage.ts
closedViewStore.ts
cloud/cloudLinkState.ts
cloud/dpop.ts
cloud/linkEnvironment.ts
cloud/managedRelayLayer.ts
cloud/publicConfig.ts
cloud/relayClientInstallDialog.ts
commandPaletteBus.ts
commandPaletteStore.ts
components/AddProjectToMachineDialog.tsx
components/AnimatedHeight.tsx
components/AnimatedWidth.tsx
components/BranchPicker.tsx
components/BranchToolbar.logic.ts
components/BranchToolbar.tsx
components/BranchToolbarBranchSelector.tsx
components/BranchToolbarEnvModeSelector.tsx
components/BranchToolbarEnvironmentSelector.tsx
components/ChatMarkdown.tsx
components/ChatView.logic.ts
components/ChatView.tsx
components/CommandBlock.tsx
components/CommandPalette.logic.ts
components/CommandPaletteLookups.ts
components/ComposerContextLabel.tsx
components/ComposerContextPermissions.tsx
components/ComposerPromptEditorTiptap.tsx
components/ConnectionStatusDot.tsx
components/ContextChip.tsx
components/CustomSnoozeDialog.tsx
components/DiffFilePathCopyButton.tsx
components/DiffPanel.tsx
components/DiffPanelShell.tsx
components/DiffWorkerPoolProvider.tsx
components/EnvironmentContextChip.tsx
components/EnvironmentMachineIcon.tsx
components/GitActionsControl.logic.ts
components/GitActionsControl.tsx
components/GitHubStarPrompt.tsx
components/Icons.tsx
components/JetBrainsIcons.tsx
components/ManagedPolicy.tsx
components/NoActiveThreadState.tsx
components/PersistentThreadTerminals.tsx
components/PreviousWorktreeItemContent.tsx
components/ProjectEnvironmentBadge.tsx
components/ProjectFavicon.tsx
components/ProjectMonogram.tsx
components/ProjectPinButton.tsx
components/ProjectScriptsControl.tsx
components/PullRequestContextDetails.tsx
components/PullRequestThreadDialog.tsx
components/RelativeTime.tsx
components/RenderErrorBoundary.tsx
components/RightPanelSheet.tsx
components/RightPanelTabs.tsx
components/ServerUpdateAction.tsx
components/Sidebar.logic.ts
components/Sidebar.snooze.ts
components/SidebarStageBackdrop.tsx
components/SourceControlAppAccessNotice.tsx
components/SourceControlIconArtwork.tsx
components/StartTruncatedPath.tsx
components/T3AppIcon.tsx
components/T3Wordmark.tsx
components/ThreadChipHoverCard.tsx
components/ThreadContextChip.tsx
components/ThreadHoverCard.tsx
components/ThreadLinkPicker.logic.ts
components/ThreadLinkPicker.tsx
components/ThreadRouteView.tsx
components/ThreadStatusIndicators.tsx
components/ThreadTerminalDrawer.tsx
components/WorkspaceBreadcrumb.tsx
components/WorkspacePageContainer.tsx
components/WorkspacePageHeader.tsx
components/WorktreeBaseBranchPicker.tsx
components/WorktreeRepositoriesControl.tsx
components/auth/ConnectAgentSurface.logic.ts
components/auth/ConnectAgentSurface.tsx
components/chat/AgentElapsed.tsx
components/chat/ApprovalText.tsx
components/chat/AssistantCitationChip.tsx
components/chat/AssistantCitationCommentEditor.tsx
components/chat/AssistantCitationSource.tsx
components/chat/AssistantSelectionToolbar.tsx
components/chat/BackgroundWorkDetails.tsx
components/chat/ChatBannerLane.tsx
components/chat/ChatCanvas.tsx
components/chat/ChatCanvasContext.ts
components/chat/ChatComposer.tsx
components/chat/ChatGptSharingControl.tsx
components/chat/ChatHeader.tsx
components/chat/ChatMarkdownMedia.tsx
components/chat/ChatOverlayHosts.tsx
components/chat/ChatRightPanel.tsx
components/chat/ChatTerminalDrawers.tsx
components/chat/ChildThreadApprovals.tsx
components/chat/CollapsedComposerPromptPreview.tsx
components/chat/CommandOutputPanel.tsx
components/chat/CompactComposerControlsMenu.tsx
components/chat/ComposerAttachmentStrip.tsx
components/chat/ComposerBanner.tsx
components/chat/ComposerBannerStack.tsx
components/chat/ComposerCodeBlockLanguagePicker.tsx
components/chat/ComposerCodeBlockNodeView.tsx
components/chat/ComposerCommandMenu.tsx
components/chat/ComposerCommandMenuLayer.tsx
components/chat/ComposerControl.tsx
components/chat/ComposerControlsBar.tsx
components/chat/ComposerFeedback.tsx
components/chat/ComposerFooterControls.tsx
components/chat/ComposerFreshSession.tsx
components/chat/ComposerHeldSendBanner.tsx
components/chat/ComposerImageThumbnail.tsx
components/chat/ComposerModelEffort.tsx
components/chat/ComposerPendingApprovalActions.tsx
components/chat/ComposerPendingTerminalContexts.tsx
components/chat/ComposerPendingUserInputPanel.tsx
components/chat/ComposerPrimaryActions.tsx
components/chat/ComposerPromptLengthValidation.tsx
components/chat/ComposerServerUpdateStatus.tsx
components/chat/ComposerSpeechButton.tsx
components/chat/ComposerStashBadge.tsx
components/chat/ComposerStashMenu.tsx
components/chat/ComposerSurface.tsx
components/chat/ComposerUsageLimits.tsx
components/chat/DiffStatLabel.tsx
components/chat/DraftHeroHeadline.tsx
components/chat/DraftHeroProjectHeading.tsx
components/chat/DraftProjectName.tsx
components/chat/EffortGlyph.tsx
components/chat/ExpandedImageDialog.tsx
components/chat/ExpandedImagePreview.tsx
components/chat/FeedbackRequestCard.tsx
components/chat/FileSearchResults.tsx
components/chat/FileTagChip.tsx
components/chat/GuestMessageAttachments.tsx
components/chat/GuestShareControls.tsx
components/chat/HighlightedCodeLines.tsx
components/chat/HighlightedTokens.tsx
components/chat/HtmlRenderDialog.tsx
components/chat/HtmlRenderFrame.tsx
components/chat/ImageAnnotationOverlay.tsx
components/chat/LinkRequestCard.tsx
components/chat/LinkedThreadPane.tsx
components/chat/MarkdownCodeBlock.logic.ts
components/chat/MarkdownCodeBlock.tsx
components/chat/MarkdownDetails.tsx
components/chat/MarkdownExternalLink.tsx
components/chat/MarkdownFileLink.logic.ts
components/chat/MarkdownFileLink.tsx
components/chat/MarkdownMermaidCodeBlock.tsx
components/chat/MarkdownTable.tsx
components/chat/MarkdownThreadLink.tsx
components/chat/McpAppFrame.tsx
components/chat/McpSignInAction.tsx
components/chat/MermaidDiagram.tsx
components/chat/MessageCopyButton.tsx
components/chat/MessagesTimeline.logic.ts
components/chat/MessagesTimeline.tsx
components/chat/ModelListRow.tsx
components/chat/ModelMentionChip.tsx
components/chat/ModelPickerContent.tsx
components/chat/ModelPickerSidebar.tsx
components/chat/NativeChildWorkDialog.tsx
components/chat/OpenInPicker.logic.ts
components/chat/OpenInPicker.tsx
components/chat/OpenInPickerShortcut.ts
components/chat/PanelLayoutControls.tsx
components/chat/PierreEntryIcon.tsx
components/chat/ProposedPlanCard.tsx
components/chat/ProviderInstanceIcon.tsx
components/chat/ProviderModelPicker.logic.ts
components/chat/ProviderModelPicker.tsx
components/chat/ProviderPackageIcon.tsx
components/chat/ProviderStartingIcon.tsx
components/chat/ProviderStatusBanner.tsx
components/chat/ProviderSubagentBar.tsx
components/chat/PushHooksApprovalDetails.tsx
components/chat/QueuedRunsControl.tsx
components/chat/ReadOnlyComposerBar.tsx
components/chat/ReadOnlyThreadTimeline.tsx
components/chat/RightPanelSurfaceContent.tsx
components/chat/SecretRequestCard.tsx
components/chat/ShellCommandBlock.tsx
components/chat/SideThreadPane.tsx
components/chat/SkillInlineText.tsx
components/chat/SnapShotAttachmentDetails.tsx
components/chat/SubagentTooltipContent.tsx
components/chat/TerminalContextInlineChip.tsx
components/chat/ThreadActivityAnnouncer.tsx
components/chat/ThreadActivityBanners.tsx
components/chat/ThreadAutomationsPanel.tsx
components/chat/ThreadDetailsCard.tsx
components/chat/ThreadDetailsControl.tsx
components/chat/ThreadDetailsIssueRows.tsx
components/chat/ThreadDetailsItemsMenu.tsx
components/chat/ThreadDetailsMachineLoad.tsx
components/chat/ThreadDetailsPanel.tsx
components/chat/ThreadDetailsPrRow.tsx
components/chat/ThreadDetailsPrRows.tsx
components/chat/ThreadDetailsSection.tsx
components/chat/ThreadDetailsTasks.tsx
components/chat/ThreadDetailsUsage.logic.ts
components/chat/ThreadDetailsUsage.tsx
components/chat/ThreadErrorBanner.tsx
components/chat/ThreadFindBar.tsx
components/chat/ThreadFindProvider.tsx
components/chat/ThreadLineageWorkflowRow.tsx
components/chat/ThreadNow.tsx
components/chat/ThreadRelationshipIcon.tsx
components/chat/ThreadRelationshipsControl.tsx
components/chat/ThreadRepositorySections.tsx
components/chat/ThreadServersPanel.tsx
components/chat/ThreadStatusLine.tsx
components/chat/ThreadTimeline.tsx
components/chat/ThreadVisitWatermark.tsx
components/chat/TimelineAssistantRows.tsx
components/chat/TimelineMinimap.tsx
components/chat/TimelineOverlays.tsx
components/chat/TimelinePendingApprovalRow.tsx
components/chat/TimelineRowParts.tsx
components/chat/TimelineSystemDivider.tsx
components/chat/TimelineToolActivityIcon.tsx
components/chat/TimelineUserMessageRow.logic.ts
components/chat/TimelineUserMessageRow.tsx
components/chat/TimelineV2EventRow.logic.ts
components/chat/TimelineV2EventRow.tsx
components/chat/TimelineWorkEntryRow.logic.ts
components/chat/TimelineWorkEntryRow.tsx
components/chat/TimelineWorkGroupRows.logic.ts
components/chat/TimelineWorkGroupRows.tsx
components/chat/TraitsPicker.tsx
components/chat/TraitsSpeed.tsx
components/chat/TriageDraftHero.tsx
components/chat/UsageLimitRecoveryBanner.tsx
components/chat/UserMessageContextChips.tsx
components/chat/V2ItemInspector.logic.ts
components/chat/V2ItemInspector.tsx
components/chat/V2LifecycleRow.logic.ts
components/chat/V2LifecycleRow.tsx
components/chat/VoiceInputErrorPill.tsx
components/chat/VoiceInputPill.tsx
components/chat/VoiceInputSetup.tsx
components/chat/WorkLog.tsx
components/chat/WorkflowOpeningBlock.tsx
components/chat/WorkspaceEntryIcon.tsx
components/chat/WorktreeSetupCard.tsx
components/chat/ZoomableImage.tsx
components/chat/assistantCitationCommentDismissal.ts
components/chat/backgroundThread.ts
components/chat/canvasStore.ts
components/chat/chatCanvasLayout.ts
components/chat/chatViewSend.ts
components/chat/citationProcedure.ts
components/chat/compaction.logic.ts
components/chat/composerAttachmentFiles.ts
components/chat/composerAttachmentReferences.ts
components/chat/composerCommandKey.ts
components/chat/composerContextUndo.ts
components/chat/composerControlsOwnership.ts
components/chat/composerEventScope.ts
components/chat/composerFocusRedirect.ts
components/chat/composerImagePersistence.ts
components/chat/composerMentionDrag.ts
components/chat/composerMenuHighlight.ts
components/chat/composerModelMentions.ts
components/chat/composerPromptHistory.ts
components/chat/composerProviderState.tsx
components/chat/composerSend.logic.ts
components/chat/composerShortcuts.ts
components/chat/composerSlashCommandSearch.ts
components/chat/composerSubmission.ts
components/chat/composerThreadImport.ts
components/chat/composerTypingGuard.ts
components/chat/copySnapshot.ts
components/chat/draftHeroTransition.ts
components/chat/externalLinkContextMenu.ts
components/chat/folderDrop.ts
components/chat/freshSessionArms.ts
components/chat/guestMessageStyle.tsx
components/chat/guestShareAvailability.ts
components/chat/guestShareDialogState.ts
components/chat/hostImageUrl.ts
components/chat/markdownActionFailure.ts
components/chat/markdownChipPunctuation.ts
components/chat/markdownFindContext.ts
components/chat/markdownFragments.ts
components/chat/markdownHast.logic.ts
components/chat/markdownImageGallery.ts
components/chat/markdownIslands.ts
components/chat/markdownRenderer.ts
components/chat/markdownStreamBlocks.ts
components/chat/markdownTextDirection.ts
components/chat/mcpAppDocumentLink.ts
components/chat/modelPickerKeys.ts
components/chat/optimisticUserMessages.ts
components/chat/pageScrollController.ts
components/chat/pendingDraftWork.ts
components/chat/preparingComposerImages.ts
components/chat/providerIconUtils.ts
components/chat/queuedMessageEdit.ts
components/chat/restingComposerControlsMeasurement.ts
components/chat/runtimeModeConfig.ts
components/chat/tablePng.ts
components/chat/threadContextDrag.ts
components/chat/threadContextDrop.logic.ts
components/chat/threadDetailsCardLayout.ts
components/chat/threadDetailsItems.ts
components/chat/threadDetailsPanelStyles.ts
components/chat/threadFind.ts
components/chat/threadFindHighlights.ts
components/chat/threadFindPosition.ts
components/chat/threadFindStore.ts
components/chat/threadOverlayRetention.ts
components/chat/timelineMinimapItems.ts
components/chat/timelineMinimapWheel.ts
components/chat/timelineRowContext.ts
components/chat/timelineScrollAnchoring.ts
components/chat/timelineScrollTarget.ts
components/chat/timelineViewport.ts
components/chat/turnDetailAnnouncement.ts
components/chat/useApplyThreadModelPick.ts
components/chat/useAssistantCitationTarget.ts
components/chat/useAttachmentPreviewHandoff.ts
components/chat/useAutoBalanceUpdateBanner.tsx
components/chat/useChatShortcuts.ts
components/chat/useChatTerminalActions.ts
components/chat/useComposerAttachmentIntake.ts
components/chat/useComposerContextImport.ts
components/chat/useComposerFocus.ts
components/chat/useComposerImageGroups.ts
components/chat/useComposerMenuItems.ts
components/chat/useComposerMenuState.ts
components/chat/useComposerMultilinePrompt.ts
components/chat/useComposerProviderModel.ts
components/chat/useComposerRestingTransition.ts
components/chat/useComposerResume.ts
components/chat/useComposerSelection.ts
components/chat/useComposerSend.ts
components/chat/useComposerStash.ts
components/chat/useComposerTriggerState.ts
components/chat/useComposerTypingGuard.ts
components/chat/useDraftEnvironmentRouting.ts
components/chat/useDraftHeroLayoutTransition.ts
components/chat/useFocusComposerOnThreadOpen.ts
components/chat/useForceStopThread.ts
components/chat/useLocalDispatchState.ts
components/chat/useMultipleModelSend.ts
components/chat/usePasteToFocusComposer.ts
components/chat/usePendingThreadRequests.ts
components/chat/useProjectCloneBanner.tsx
components/chat/useProjectScriptEditing.ts
components/chat/usePromptSuggestion.ts
components/chat/useProviderWorkspaceSnapshotRefresh.ts
components/chat/usePullRequestDraftThread.ts
components/chat/useQueuedRunEdit.ts
components/chat/useRestingComposerControlsLayout.ts
components/chat/useRightPanelActions.ts
components/chat/useSideChat.ts
components/chat/useSystemComposerBanners.tsx
components/chat/useTallEnoughToFold.ts
components/chat/useThreadFind.ts
components/chat/useThreadFindNavigation.ts
components/chat/useThreadFindPositionReader.ts
components/chat/useThreadLifecycle.tsx
components/chat/useTimelineFollow.ts
components/chat/useTimelinePositionRestore.ts
components/chat/useTimelineRewind.ts
components/chat/useTimelineRows.ts
components/chat/useUsageLimitsPanel.ts
components/chat/useWorktreeSetup.ts
components/chat/workspaceFileDrop.ts
components/composerAttachmentInsertion.ts
components/composerCodeBlockHighlight.ts
components/composerContextActions.ts
components/composerContextPresentation.tsx
components/composerFooterLayout.ts
components/composerInlineChip.ts
components/composerInlineTokenPaste.ts
components/composerSelection.ts
components/contextChipParts.tsx
components/contextPresentationRegistry.ts
components/device/DeviceAndroidFoldControls.tsx
components/device/DeviceControlsRail.tsx
components/device/DeviceDuoControls.tsx
components/device/DeviceDuoGlyph.tsx
components/device/DeviceDuoViewport.tsx
components/device/DeviceHostUpdates.tsx
components/device/DeviceLoadingView.tsx
components/device/DevicePanel.tsx
components/device/DevicePhoneViewport.tsx
components/device/DeviceSetup.tsx
components/device/DeviceStreamView.tsx
components/device/DeviceToolsPanel.tsx
components/device/DeviceWorkspace.tsx
components/device/deviceFold.ts
components/device/deviceFrameLayout.ts
components/device/deviceHubApi.ts
components/device/deviceHubAtoms.ts
components/device/deviceModels.ts
components/device/deviceStreamSession.ts
components/device/mountDeviceViewer.ts
components/device/phoneTrackpad.ts
components/device/useDeviceControls.ts
components/diffs/AnnotatableCodeView.tsx
components/diffs/DiffCommentAnnotation.tsx
components/diffs/DiffFileLoadingBoundary.tsx
components/diffs/DiffFileStatus.tsx
components/diffs/DiffFileTree.tsx
components/diffs/StyledDiffCodeView.tsx
components/diffs/commentSubmitShortcut.ts
components/diffs/diffFileTree.logic.ts
components/diffs/diffHeaderClick.ts
components/diffs/useCodeViewFileReveal.ts
components/diffs/useCodeViewScrollRestore.ts
components/diffs/useHideTestFiles.ts
components/diffs/useReviewFilePatches.ts
components/editorIcons.ts
components/files/AttachmentFilePreview.tsx
components/files/AudioPreview.tsx
components/files/BinaryFilePreview.tsx
components/files/BinaryViewer.tsx
components/files/BrowserDocumentFrame.tsx
components/files/ChunkedMarkdown.tsx
components/files/DelimitedTablePreview.tsx
components/files/DocumentPages.tsx
components/files/EpubMediaDialog.tsx
components/files/EpubNarration.tsx
components/files/EpubViewer.tsx
components/files/FileBreadcrumbs.tsx
components/files/FileBrowserPanel.tsx
components/files/FileExplorerPane.tsx
components/files/FileMarkdownPreview.tsx
components/files/FilePasswordPrompt.tsx
components/files/FilePreviewPanel.tsx
components/files/FontFilePreview.tsx
components/files/FontViewer.tsx
components/files/InlineAudioPreview.tsx
components/files/LargeFilePreview.tsx
components/files/LargeTextViewer.tsx
components/files/MermaidFilePreview.tsx
components/files/MermaidViewer.tsx
components/files/NotebookPreview.tsx
components/files/OfficeFilePreview.tsx
components/files/OfficeViewer.tsx
components/files/OpenXmlOfficeViewer.tsx
components/files/PdfViewer.tsx
components/files/PreviewImage.tsx
components/files/PreviewImageContent.tsx
components/files/ReadOnlySourcePreview.tsx
components/files/VirtualTablePreview.tsx
components/files/archiveImageUrl.ts
components/files/binaryPreview.worker.ts
components/files/binaryPreviewProtocol.ts
components/files/decodeImagePreview.ts
components/files/documentPreviewXml.ts
components/files/epubMedia.ts
components/files/epubPreview.ts
components/files/epubSource.ts
components/files/extendedDocumentPreview.ts
components/files/fileCommentAnnotations.ts
components/files/fileContentRevision.ts
components/files/fileEditorDismissal.ts
components/files/fileLineReveal.ts
components/files/filePath.ts
components/files/filePreviewMode.ts
components/files/fileSaveCoordinator.ts
components/files/fileSaveSessions.ts
components/files/fileSurfaceChrome.tsx
components/files/fileTreeDragMention.ts
components/files/fileTreeExpansion.ts
components/files/fileTreePathReconciliation.ts
components/files/fullFileText.ts
components/files/imageDecode.worker.ts
components/files/largeText.worker.ts
components/files/largeTextProtocol.ts
components/files/loadFileAncestors.ts
components/files/office/OfficePages.tsx
components/files/office/Presentation.tsx
components/files/office/Spreadsheet.tsx
components/files/office/WordDocument.tsx
components/files/office/document.worker.ts
components/files/office/fonts.ts
components/files/office/image-bitmap.ts
components/files/office/links.ts
components/files/office/presentation.worker.ts
components/files/office/sheet-cells.ts
components/files/office/sheet-fonts.ts
components/files/office/sheet-frame.ts
components/files/office/sheet-paint.ts
components/files/office/sheet-protocol.ts
components/files/office/sheet-sizing.ts
components/files/office/sheet-viewport.ts
components/files/office/slide-fonts.ts
components/files/office/slide-protocol.ts
components/files/office/slide-text.ts
components/files/office/spreadsheet.worker.ts
components/files/office/vector-pictures.ts
components/files/office/word-document.ts
components/files/office/word-glyphs.ts
components/files/office/word-images.ts
components/files/office/word-protocol.ts
components/files/office/word-text.ts
components/files/office/worker-rpc.ts
components/files/officeArchive.ts
components/files/officeEncryptedStreams.ts
components/files/officeEncryption.ts
components/files/officePreview.worker.ts
components/files/officePreviewProtocol.ts
components/files/openDocumentEncryption.ts
components/files/pdfDocument.ts
components/files/pdfLayout.ts
components/files/pdfViewer.css
components/files/previewFailure.ts
components/files/previewFailureMessages.ts
components/files/previewPosition.ts
components/files/previewUnlock.ts
components/files/projectFilesQueryState.ts
components/files/readBinaryPreview.ts
components/files/readBoundedDocument.ts
components/files/sourceSelection.ts
components/files/useDirectoryEntries.ts
components/files/useEditableAfterHighlight.ts
components/files/useFileDownload.ts
components/issue/IssueCommentComposer.tsx
components/issue/IssueDetailGhost.tsx
components/issue/IssueDetailPanel.tsx
components/issue/IssueLinkPreview.tsx
components/issue/IssueThreadLinks.tsx
components/issue/issueListPreferences.ts
components/issue/issuePresentation.tsx
components/media/AttachmentImage.tsx
components/media/MediaActions.tsx
components/media/MediaVideoPlayer.tsx
components/media/OpenMediaLink.tsx
components/media/mediaContent.ts
components/preview/AgentBrowserCursor.tsx
components/preview/BrowserMockup.tsx
components/preview/PreviewAnnotationSpeech.tsx
components/preview/PreviewChromeRow.tsx
components/preview/PreviewEmptyState.tsx
components/preview/PreviewFaviconIcon.tsx
components/preview/PreviewFindBar.tsx
components/preview/PreviewLocalServerCard.tsx
components/preview/PreviewMoreMenu.tsx
components/preview/PreviewPanel.tsx
components/preview/PreviewPanelShell.tsx
components/preview/PreviewRecentUrlCard.tsx
components/preview/PreviewUnreachable.tsx
components/preview/PreviewView.tsx
components/preview/RightPanelResizeHandle.tsx
components/preview/ThreadPreviewMiniPlayer.tsx
components/preview/ZoomIndicator.tsx
components/preview/addBrowserSurface.ts
components/preview/agentBrowserCursorLogic.ts
components/preview/agentOpenedPreviews.ts
components/preview/closePreviewSession.ts
components/preview/errorCodeMessages.ts
components/preview/fileExplorerLabel.ts
components/preview/openDiscoveredPort.ts
components/preview/openPreviewSession.ts
components/preview/openTerminalLinkInPreview.ts
components/preview/previewActionBus.ts
components/preview/previewBridge.ts
components/preview/previewConstants.ts
components/preview/previewEmptyStateLogic.ts
components/preview/previewMiniPlayerGesture.ts
components/preview/previewMiniPlayerLayout.ts
components/preview/showPreviewPopup.ts
components/preview/thumbButtons.ts
components/preview/useDiscoveredLocalServers.ts
components/preview/usePreviewSession.ts
components/projectScriptEditor.tsx
components/promptLinks/copyPromptLink.ts
components/pullRequest/ChangeBreakdownGrid.tsx
components/pullRequest/LinkPullRequestDialog.tsx
components/pullRequest/PullRequestActionsMenu.tsx
components/pullRequest/PullRequestActivityUnavailableState.tsx
components/pullRequest/PullRequestBaseBranch.tsx
components/pullRequest/PullRequestCandidatePicker.tsx
components/pullRequest/PullRequestChangeBreakdownStat.tsx
components/pullRequest/PullRequestChecksPopover.tsx
components/pullRequest/PullRequestCodeTab.tsx
components/pullRequest/PullRequestCommentBody.tsx
components/pullRequest/PullRequestCommentForm.tsx
components/pullRequest/PullRequestComposer.tsx
components/pullRequest/PullRequestCopyableCode.tsx
components/pullRequest/PullRequestDetailActions.tsx
components/pullRequest/PullRequestDetailCrumbs.tsx
components/pullRequest/PullRequestDetailLayout.tsx
components/pullRequest/PullRequestDetailPanel.tsx
components/pullRequest/PullRequestDiffUnavailableState.tsx
components/pullRequest/PullRequestEditButton.tsx
components/pullRequest/PullRequestGhosts.tsx
components/pullRequest/PullRequestGuideTab.tsx
components/pullRequest/PullRequestLabelPicker.tsx
components/pullRequest/PullRequestLinkPreview.tsx
components/pullRequest/PullRequestListFilters.tsx
components/pullRequest/PullRequestListRow.tsx
components/pullRequest/PullRequestMarkdown.tsx
components/pullRequest/PullRequestMarkdownEditor.tsx
components/pullRequest/PullRequestMarkdownTextarea.tsx
components/pullRequest/PullRequestMoreReplies.tsx
components/pullRequest/PullRequestReactions.tsx
components/pullRequest/PullRequestResolveThreadButton.tsx
components/pullRequest/PullRequestReviewAnnotation.tsx
components/pullRequest/PullRequestReviewForm.tsx
components/pullRequest/PullRequestReviewerPicker.tsx
components/pullRequest/PullRequestSpeedActions.tsx
components/pullRequest/PullRequestStackHeader.tsx
components/pullRequest/PullRequestStackLayerContent.tsx
components/pullRequest/PullRequestStackLayers.tsx
components/pullRequest/PullRequestStackMenu.tsx
components/pullRequest/PullRequestSummaryTab.tsx
components/pullRequest/PullRequestThreadLinks.tsx
components/pullRequest/PullRequestTimelineTab.tsx
components/pullRequest/PullRequestTitleEditor.tsx
components/pullRequest/PullRequestsUnavailableState.tsx
components/pullRequest/ThreadPullRequestsPanel.tsx
components/pullRequest/changeRequestTerm.ts
components/pullRequest/cutLineNotes.ts
components/pullRequest/filesViewedStore.ts
components/pullRequest/guide/GuideExcerpt.logic.ts
components/pullRequest/guide/GuideExcerpt.tsx
components/pullRequest/guide/GuideFileDiff.tsx
components/pullRequest/guide/GuideNotes.tsx
components/pullRequest/guide/GuideProse.tsx
components/pullRequest/guide/GuideRail.tsx
components/pullRequest/guide/GuideStop.tsx
components/pullRequest/guide/GuideTour.tsx
components/pullRequest/guide/guideRunStore.ts
components/pullRequest/guide/useGuideDiffFiles.ts
components/pullRequest/guide/useReviewGuideWriter.ts
components/pullRequest/holdLinkedNodeInView.ts
components/pullRequest/pullRequestCheckoutToast.ts
components/pullRequest/pullRequestDetail.logic.ts
components/pullRequest/pullRequestDiff.logic.ts
components/pullRequest/pullRequestDiffError.ts
components/pullRequest/pullRequestFilesViewed.logic.ts
components/pullRequest/pullRequestIcons.tsx
components/pullRequest/pullRequestLinkContextMenu.ts
components/pullRequest/pullRequestList.logic.ts
components/pullRequest/pullRequestListOptions.ts
components/pullRequest/pullRequestListPreferences.ts
components/pullRequest/pullRequestMarkdown.logic.ts
components/pullRequest/pullRequestPresentation.tsx
components/pullRequest/pullRequestProjectAssignment.logic.ts
components/pullRequest/pullRequestReviewStore.ts
components/pullRequest/pullRequestStackSnapshot.ts
components/pullRequest/pullRequestSummaryScroll.logic.ts
components/pullRequest/useInlineActionConfirm.ts
components/pullRequest/usePullRequestActions.ts
components/pullRequest/usePullRequestDetail.ts
components/pullRequest/usePullRequestFilesViewed.ts
components/pullRequest/usePullRequestIntentPrefetch.ts
components/pullRequest/useThreadLinkedPullRequest.ts
components/settings/AcpRegistryIcon.tsx
components/settings/ChatGptUsageButton.tsx
components/settings/ConnectionDiagnosisDetails.tsx
components/settings/EnvironmentRow.tsx
components/settings/ExpandableText.tsx
components/settings/KeybindingsSettings.logic.ts
components/settings/LinkAccessPicker.tsx
components/settings/LinkMachineSelect.tsx
components/settings/RedactedSensitiveText.tsx
components/settings/ScheduledTasksSettings.tsx
components/settings/SecretInput.tsx
components/settings/SecretProviderDialog.logic.ts
components/settings/SecretSourceInput.tsx
components/settings/SettingInheritance.tsx
components/settings/SettingsGroup.tsx
components/settings/SettingsScopeContext.tsx
components/settings/SettingsScopeSentence.tsx
components/settings/SpeechLanguageSelect.tsx
components/settings/providerDriverMeta.ts
components/settings/scheduledTasksSettings.logic.ts
components/settings/scopedSettings.ts
components/settings/settingsLayout.tsx
components/settings/settingsScope.ts
components/settings/settingsScopeAxis.ts
components/settings/settingsSearch.ts
components/settings/useRenderedSettingsPathname.ts
components/settings/useScopedSettings.ts
components/settings/useSettingsProjectGroups.ts
components/sourceControlAppAccessToast.ts
components/terminal/closingTerminals.ts
components/terminal/terminalInputWriter.ts
components/terminal/useThreadTerminalActions.ts
components/threadActionMenu.logic.ts
components/threadTitleRegenerationToast.ts
components/ui/alert-dialog.tsx
components/ui/alert.tsx
components/ui/anchoredCopyToast.ts
components/ui/autocomplete.tsx
components/ui/badge.tsx
components/ui/button.tsx
components/ui/calendar.tsx
components/ui/checkbox.tsx
components/ui/closing-positioner.tsx
components/ui/collapsible-section-header.tsx
components/ui/collapsible.tsx
components/ui/combobox.tsx
components/ui/command.tsx
components/ui/dialog-styles.ts
components/ui/dialog.tsx
components/ui/discovery-list.tsx
components/ui/draft-input.tsx
components/ui/empty.tsx
components/ui/group.tsx
components/ui/input-group.tsx
components/ui/input.tsx
components/ui/kbd.tsx
components/ui/label.tsx
components/ui/menu.tsx
components/ui/middle-truncate.tsx
components/ui/number-field.tsx
components/ui/panel-tab-close-button.tsx
components/ui/popover.tsx
components/ui/preview-card.tsx
components/ui/radio-group.tsx
components/ui/refresh-icon.tsx
components/ui/scroll-area.tsx
components/ui/select.tsx
components/ui/separator.tsx
components/ui/shared-tooltip.tsx
components/ui/sheet.tsx
components/ui/sidebar.tsx
components/ui/sidebarState.ts
components/ui/skeleton.tsx
components/ui/spinner.tsx
components/ui/standalone-page.tsx
components/ui/switch.tsx
components/ui/textarea.tsx
components/ui/toast.logic.ts
components/ui/toast.tsx
components/ui/toastHelpers.ts
components/ui/toggle-group.tsx
components/ui/toggle.tsx
components/ui/tooltip.tsx
components/ui/wizard.tsx
components/usage/UsageAccessDialog.tsx
components/usage/UsageLimits.tsx
components/usage/UsageLimitsPooled.tsx
components/usage/UsageProviderChart.tsx
components/usage/usageProviders.ts
components/usage/usageShortcuts.ts
components/workflows/WorkflowReferences.tsx
components/workflows/WorkflowRunFeed.tsx
components/workflows/WorkflowRunsAbout.tsx
components/workflows/useWorkflowEnvironmentIds.ts
components/workflows/useWorkflowThreadOpen.ts
components/workflows/workflowPane.logic.ts
composer-code-block.ts
composer-code-languages.ts
composer-editor-mentions.ts
composer-list-continuation.ts
composer-logic.ts
composer-markdown-source.ts
composer-rich-text-doc.ts
composer-rich-text.ts
composer-text-direction.ts
composer-undo-grouping.ts
composerDraftStore.ts
composerHandleContext.ts
composerPlaceholder.ts
confirmDialog.ts
connection/catalog.ts
connection/clientMetadata.ts
connection/desktopLocal.ts
connection/onboarding.ts
connection/platform.ts
connection/runtime.ts
connection/storage.ts
connection/threadTriageOutboxStore.ts
contextMenuFallback.ts
contextMenuSource.ts
diffFileActions.ts
diffPanelStore.ts
editorLabels.ts
editorMenuIcons.tsx
editorPreferences.ts
env.ts
environments/primary/desktopAuth.ts
environments/primary/httpClient.ts
environments/primary/httpLayer.ts
environments/primary/target.ts
fileContextMenu.ts
filePathDisplay.ts
guestPage.ts
hooks/FileMetadataThreadProvider.tsx
hooks/showThreadUndoNotice.ts
hooks/useActiveThreadRef.ts
hooks/useAddProjectTargets.ts
hooks/useAttachmentUploadProgress.ts
hooks/useCommitOnBlur.ts
hooks/useCopyToClipboard.ts
hooks/useDeadline.ts
hooks/useDelayedStatus.ts
hooks/useEnvironmentDisconnectDelay.ts
hooks/useFileMetadata.ts
hooks/useHandleNewThread.ts
hooks/useHtmlRenderTheme.ts
hooks/useIncrementalTimelineEntries.ts
hooks/useLegendListRef.ts
hooks/useLiveRefresh.ts
hooks/useLiveRegion.ts
hooks/useLoadBalancedEnvironment.ts
hooks/useLocalStorage.ts
hooks/useLogicalProjectEnvironments.ts
hooks/useMediaQuery.ts
hooks/useNowMinute.ts
hooks/useNowSecond.ts
hooks/useOpenPanelPullRequestUrl.ts
hooks/useOpenSurfaceInMainView.ts
hooks/useOrderWhileOpen.ts
hooks/usePreviewPanelInlineSize.ts
hooks/useProactivePanels.ts
hooks/useProjectGroupUpdate.ts
hooks/usePullRequestChecksRefresh.ts
hooks/usePullRequestLinking.ts
hooks/useRelativeTimeState.ts
hooks/useRemoveClonedProject.ts
hooks/useResizableWidth.ts
hooks/useResizeDrag.ts
hooks/useRightPanelSurfaceClose.ts
hooks/useScratchProject.ts
hooks/useSettings.ts
hooks/useSideThreadTrigger.ts
hooks/useSoftwareKeyboardOpen.ts
hooks/useStableCallback.ts
hooks/useStartTriage.ts
hooks/useSupportsMultiplePullRequests.ts
hooks/useT3ProjectFileScripts.ts
hooks/useTheme.ts
hooks/useThreadActionMenu.ts
hooks/useThreadActions.ts
hooks/useThreadRouteTarget.ts
hooks/useWorkspaceMutationRefresh.ts
hooks/useWorkspaceRevision.ts
hooks/useWorktreeRepositoryChoices.ts
hostedPairing.ts
i18n/I18nProvider.tsx
i18n/initializeI18n.ts
i18n/locales.ts
i18n/messages.ts
i18n/runtime.ts
i18n/translations/de.json
i18n/translations/en.json
i18n/translations/es.json
i18n/translations/fr.json
i18n/translations/ja.json
i18n/translations/ko.json
i18n/translations/pl.json
i18n/translations/pt-BR.json
i18n/translations/ru.json
i18n/translations/sv.json
i18n/translations/zh.json
index.css
keybindings.ts
keyboardLayout.ts
lib/accessibilityAnnouncements.ts
lib/addProjectToMachine.ts
lib/annotationStroke.ts
lib/announce.ts
lib/archivedThreadsState.ts
lib/assistantCitationNavigation.ts
lib/assistantTextSelection.ts
lib/attachmentUploadQueue.ts
lib/attachmentUploadState.ts
lib/backgroundActivityReporter.ts
lib/baseRefChoices.ts
lib/chatThreadActions.ts
lib/composerContextRecords.ts
lib/composerContextReferences.ts
lib/composerDraftUploads.ts
lib/contextChipAccents.ts
lib/contextWindow.ts
lib/copiedComposerAttachments.ts
lib/copyThreadReference.ts
lib/cycleThreadTerminal.ts
lib/desktopPasteAsText.ts
lib/desktopSnapShot.ts
lib/diffCollapse.ts
lib/diffFileContents.ts
lib/diffRendering.ts
lib/documentActivity.ts
lib/draftWorkspaceDefaults.ts
lib/editableFocus.ts
lib/elementContext.ts
lib/formatBytes.ts
lib/imageCanvas.ts
lib/imageCompression.ts
lib/imageCompression.worker.ts
lib/incrementalHighlighting.ts
lib/lruCache.ts
lib/lucideIconByName.ts
lib/moveDraftToProject.ts
lib/observeIntersection.ts
lib/observeResize.ts
lib/openIssueLink.ts
lib/openPullRequestLink.ts
lib/preserveReadingPosition.ts
lib/previewAnnotation.ts
lib/previewFocus.ts
lib/projectScriptKeybindings.ts
lib/projectScriptTerminal.ts
lib/readableSyntaxTheme.ts
lib/retargetDraftWorkspace.ts
lib/revealThreadTerminal.ts
lib/runtime.ts
lib/seedDraftModelSelection.ts
lib/selectionActions.ts
lib/sideChatPane.ts
lib/snapShotAnimation.ts
lib/snapShotSource.ts
lib/softwareKeyboard.ts
lib/storage.ts
lib/surfaceShortcutKey.ts
lib/syntaxHighlighting.ts
lib/t3ProjectFileDefaults.ts
lib/terminalCloseConfirm.ts
lib/terminalCloseShortcut.ts
lib/terminalContext.ts
lib/terminalFocus.ts
lib/threadContextAttachment.ts
lib/tickTextContent.ts
lib/toolCallDiff.ts
lib/utils.ts
lib/videoFirstFrame.ts
lib/visibleAnimation.ts
lib/windowControlsOverlay.ts
lib/workspaceFocus.ts
linkedThreadSurface.ts
localApi.ts
localEnvironment.ts
markdown-clipboard.ts
markdown-links.ts
markdown/markdownText.ts
markdown/wordsHast.ts
markdown/wordsWasm.d.ts
markdownFileHostPath.ts
modelOrdering.ts
modelPickerVisibility.ts
modelSelection.ts
observability/clientTracer.ts
panelAnimations.ts
pendingUserInput.ts
pierre-icons.ts
pierre-tree-theme.ts
portDiscoveryState.ts
previewMiniPlayerStore.ts
previewStateStore.ts
projectIconColors.ts
projectIdentity.ts
projectScripts.ts
promptStashStore.ts
proposedPlan.ts
providerInstances.ts
providerModels.ts
providerSkillSearch.ts
questionAttachments.ts
remoteOpen.ts
reviewCommentContext.ts
rightPanelLayout.ts
rightPanelStore.ts
rpc/atomRegistry.ts
rpc/requestLatencyState.ts
session-logic.ts
settleAndAdvance.ts
shortcutModifierState.ts
shortcuts/dispatcher.ts
sidebarPendingFileDropStore.ts
sidebarProjectGrouping.ts
sourceControlPresentation.tsx
speech/appleSpeech.ts
speech/browserMicrophones.ts
speech/browserPcmCapture.ts
speech/browserVoiceInput.ts
speech/microphoneOrder.ts
speech/pcmResampler.ts
speech/pcmWorklet.ts
speech/preferredSpeechLanguages.ts
speech/requestMicrophone.ts
speech/runEnvironmentSpeech.ts
speech/useDictationShortcut.ts
speech/useDictationSubmissionShortcut.ts
speech/useEnvironmentSpeechInput.ts
speech/useTextFieldSpeech.tsx
speech/voiceConsent.ts
speech/voiceInputSession.ts
state/assets.ts
state/attachments.ts
state/clientHostEnvironment.ts
state/device.ts
state/entities.ts
state/environmentAtomList.ts
state/environments.ts
state/filesystem.ts
state/git.ts
state/issueTrackers.ts
state/issues.ts
state/linkedThreadView.ts
state/managedPolicy.ts
state/mcpApps.ts
state/olderSettledShelf.ts
state/orchestration.ts
state/paginatedBranches.ts
state/peerLinks.ts
state/peerPairingCode.ts
state/portForwards.ts
state/presentation.ts
state/preview.ts
state/previewStream.ts
state/primaryEnvironment.ts
state/projectClones.ts
state/projects.ts
state/pullRequests.ts
state/queries.ts
state/query.ts
state/relay.ts
state/review.ts
state/revisionedQuery.ts
state/runtimeModeLimits.ts
state/server.ts
state/serverProviders.logic.ts
state/session.ts
state/shell.ts
state/sourceControl.ts
state/sourceControlActions.ts
state/terminal.ts
state/terminalSessions.ts
state/threads.ts
state/use-atom-command.ts
state/use-atom-query-runner.ts
state/use-orchestration-command.ts
state/usePullRequestStack.ts
state/v2ItemSupport.ts
state/vcs.ts
state/waitForAtomValue.ts
terminal-links.ts
terminal/ghostty/core.ts
terminal/ghostty/fonts/LICENSE
terminal/ghostty/fonts/SymbolsNerdFontMono-Regular.woff2
terminal/ghostty/keyCodes.ts
terminal/ghostty/renderer.ts
terminal/ghostty/runtime.ts
terminal/ghostty/surface.ts
terminal/ghostty/vendor/ghostty-vt.wasm
terminal/ghostty/vendor/ghostty-write-pty.wasm
terminalUiStateStore.ts
textDirection.ts
themeBackground.ts
themeCss.ts
themePalette.ts
threadRepositoryPinsStore.ts
threadRoutes.ts
threadSync.ts
timestampFormat.ts
types.ts
uiStateStore.ts
useNativeFileDrag.ts
versionSkew.ts
vite-env.d.ts
workspaceTitlebar.ts
worktreeCleanup.ts
worktreeLayoutApproval.ts
worktreeRepositoryChoiceStore.ts
```

</details>

**Dependencies at Consola's versions, not t3's.** `packages/agent-ui/package.json` names
the chat's external dependencies at the versions t3's lockfile resolves for
`apps/web` at `c1bc3845` (with `catalog:` where Consola's catalog has the entry), except
four, which stay at the versions Consola's own packages use:

| Dependency | agent-ui | t3 | Why |
|---|---|---|---|
| `react`, `react-dom` | 19.2.4 (peer `^19.2.4`) | 19.3.0 | Consola's apps are on `^19.2.4` (`apps/desktop`, `apps/website`, `apps/cloud-web`). With 19.3.0 in the workspace, pnpm moved the React peer that `better-auth` resolves for `cloud-api` and `cloud-web`, and that `@pierre/diffs` resolves for `client-runtime`, so packages that never import the chat would run on another React. The chat typechecks and runs on 19.2.4; React is a peer and external in the build, so a page renders it with its own. |
| `@types/react`, `@types/react-dom` | 19.2.10, 19.2.3 | `~19.3.0` | Follow `react`: the 19.2 types for the 19.2 runtime. |
| `playwright` | 1.62.1 | 1.64.1 | Consola's E2E suites use `@playwright/test` `^1.62.1` (`apps/desktop`, `apps/website`). 1.64.1 moved the `playwright` peer of `vite-plus` in 33 importers. The chat's browser tests run on 1.62.1's Chromium. |

The last copy kept these four where Consola's packages are, not where t3 is: moving
them moves Consola's apps. When Consola's own React or Playwright moves, move them
with it.

The last copy also left the chat's markdown dependencies (`react-markdown`, `remark-*`,
`unified`, `vfile`, `mdast-util-from-markdown`, `micromark-util-combine-extensions`
and their types), which the chat no longer imports since t3 renders markdown with
`@pierre/words`; and it took `@noble/ciphers`, `@tiptap/extension-paragraph`, `parse5`
and `property-information`, which it now does.

**The last copy of the chat:** the closure was computed again as above in the clone at
`c1bc3845`, copied over `src/t3/` (which was emptied first, so the files that left it
went), with `components/device/models/sources.json` checked for a licence before any
model, and `apps/web/package.json` and t3's lockfile compared with
`packages/agent-ui/package.json`, the four dependencies above left at Consola's
versions. 61 files are new (59 of the closure, `pl.json` and `wordsWasm.d.ts`) and 7
left. Nothing re-syncs it again.


## Local changes to copied files

| File | Change | Why |
|---|---|---|
| `packages/*/package.json` (all 34) | Adds the line `"license": "MIT",` after `"private": true,` | t3 leaves `license` unset. Consola's rule is that every `package.json` names its licence, and a copied package keeps t3's MIT. Nothing else in the files changes. |

At the copy no other copied file differed from `c1bc3845`, the lifted files in
`apps/server/` included (its `tsconfig.json` too). `apps/server/package.json` is
Consola's, not t3's, though it keeps t3's name, `t3`.

This is the last time the table is kept file by file. From the next issue of
project 42 on, the port edits copied files as it forks them, and records why in its
own commits and packages, not here ("This is the last copy", above). What has left
the folder is under "Forked out of this folder"; the files here that import it (their
imports, and their `package.json` dependency on it) are its importers, changed with it.

**Dropped at the last copy: the OpenCode Go edit.** Until `c1bc3845`,
`packages/provider-opencode/src/server/driver.ts` passed `enabled: false` to its
`readOpenCodeGoUsageLimits` call, which reads the person's OpenCode Go API key from
OpenCode's `auth.json` and its `opencode.db` `credential` table (with `node:sqlite`,
which no file system a host provides can stop) and sends it to `opencode.ai`; no
setting or injected service turned it off, and five driver tests of that read were
skipped (`NOT_RUN_HERE`, in a `vitest.config.ts` of Consola's). t3 now runs that read
only when the instance has usage access (`withUsageAccess(usageAccess, …)`, from
`provider-core`'s `usageLimits.ts`, now `@consola/harness-core`'s), which the driver's `create` takes as an input. The
host's credentials guard answers it no for every driver (`@consola/host`'s
`AGENTS.md`, "The host never reads a CLI's login"), so the file is t3's again, byte
for byte, with its test script, and the driver's tests all run. It left this folder
since with its package (`packages/harness-opencode/src/server/driver.ts`, still t3's
byte for byte; "Forked out of this folder", above).

## Consola's side

Files Consola writes for this folder (not copied):

- `vendor/t3code/package.json`: `@consola/t3code-vendor`, private. It stands
  in for t3's root `package.json` and holds what the copied packages' scripts
  expect at the root: `@effect/tsgo` 0.67.1, `vite-plus` and `@types/node`
  (catalog).
- This file.
- `apps/server/package.json` (`t3`), `apps/server/vitest.config.ts`, and
  `packages/provider-claude/`'s, `packages/provider-codex/`'s and
  `packages/server-orchestration/`'s `package.json`, `tsconfig.json`,
  `vitest.config.ts` and entry files: see "Lifted by Consola".

In the repository root:

- `patches/`: t3's patch files, byte for byte, for each patched package the
  copied packages and the chat install: `@cursor__sdk@1.5.2.patch`,
  `effect@4.1.6.patch` (t3's MCP Events extension on `effect/ai`, until Effect
  ships it), `@effect__platform-node-shared@4.1.6.patch`,
  `@effect__vitest@4.1.6.patch`,
  `@ff-labs__fff-node@0.11.0.patch` (for the lifted server files: it adds the
  `*Async` search methods `apps/server/src/workspace/WorkspaceSearchIndex.ts`
  calls),
  `@generaltranslation__format@0.1.9.patch` and `gt-i18n@1.0.40.patch` (the
  chat's translations), `@legendapp__list@3.9.0.patch` (the chat's lists),
  `@muse-code__sdk@1.4.6.patch`, `@pierre__diffs@1.7.0-beta.4.patch`,
  `@vitest__browser@5.1.1.patch` (Vite+'s browser tests, which the chat's run
  on), `@zip.js__zip.js@2.25.0.patch` (`client-runtime`),
  `mdast-util-math@3.0.0.patch`, `mdast-util-to-hast@13.2.1.patch`,
  `micromark-extension-gfm-table@2.1.1.patch`,
  `micromark-extension-llm-math@3.1.0.patch`, `micromark@4.0.2.patch`. The
  last copy replaced the Cursor SDK's and Effect's older patches, and left out
  t3's new `@exodus__bytes@1.15.1.patch`, for a package nothing here installs.
  They live here, not in `vendor/`, because Vercel uploads `patches/` and not
  `vendor/`, and pnpm opens every patch `pnpm-workspace.yaml` names before it
  installs anything.
  pnpm applies a patch to every copy of that version in the workspace, so
  Consola's own `micromark@4.0.2`, `mdast-util-to-hast@13.2.1` and
  `micromark-extension-gfm-table@2.1.1` (the desktop's and the website's
  markdown) get t3's patches too. They cache work (`micromark`,
  `mdast-util-to-hast`) and teach the table tokenizer about math
  (`micromark-extension-gfm-table`), which changes nothing without a math
  extension.
- `pnpm-workspace.yaml`, carrying over what the copied packages need from
  t3's settings. Consola and t3 are both on pnpm 12 (Consola on 12.21.0 since
  its PR #69, t3 on 12.14.0), so each setting keeps t3's key and nothing is
  translated; until that move this branch wrote them for pnpm 10, whose
  `onlyBuiltDependencies` it never added to:
  - `packages`: `vendor/t3code`, `vendor/t3code/packages/*` and
    `vendor/t3code/apps/*` (`t3`, the lifted server).
  - `catalog`: every entry of t3's catalog a copied `package.json` names with
    `catalog:`, at t3's version (at the last copy: Effect and `@effect/*`
    4.1.6, Vite+ 1.8.0, and the new `remark-cjk-friendly` and
    `remark-cjk-friendly-gfm-strikethrough`). (The lifted server, `t3`, names
    exact versions.)
  - `patchedDependencies`: the seventeen patches above.
  - `overrides`, each scoped to the edge t3 needs:
    `'@effect/vitest>vitest': '-'` (t3's patch makes `@effect/vitest` import
    `vite-plus/test`); `@opencode/client`, `@opencode/protocol` and
    `@opencode/schema` `>effect: 4.1.6` (OpenCode 2 pins an exact Effect and
    its schemas fail to decode under a second copy; t3 overrides `effect`
    everywhere, and without the first the client's peer asks for 4.0.1);
    `remark-math>micromark-extension-math: npm:micromark-extension-llm-math@3.1.0`
    (t3's math tokenizer); t3's eight
    `'@anthropic-ai/claude-agent-sdk>@anthropic-ai/claude-agent-sdk-<platform>': '-'`,
    which leave out the Claude executables the SDK bundles (the adapter is
    always handed the person's own `claude`, never the bundled one); and
    `'@anthropic-ai/claude-agent-sdk>@anthropic-ai/sdk': 0.93.0`, the SDK's
    peer at the version t3's lockfile has. Left to itself pnpm installs the
    newest (1.12.0), which depends on `@opentelemetry/api`, and that moves the
    optional-peer resolutions of Consola's own packages (`better-auth`,
    `drizzle-orm`, `vitest`) in the lockfile. For the chat,
    `'@tiptap/react>@tiptap/extension-bubble-menu'` and `-floating-menu` at
    3.31.3, the version t3's lockfile has. The last copy dropped
    `'@pierre/trees>@pierre/theming'`: `@pierre/trees` 1.0.0 no longer
    depends on it, and t3 dropped the override too.
  - `packageExtensions`: `@effect/vitest` depends on `vite-plus` 1.8.0, as in
    t3, because of the same patch.
  - `peerDependencyRules.allowedVersions`: `vite` is allowed for
    `vitest@5`, `@vitest/mocker@5` and `@vitejs/plugin-react@6`. Vite+ runs
    its Vitest on its own Vite build, `@voidzero-dev/vite-plus-core`, whose
    version (8.3.8001 for Vite+ 1.8.0) is outside their ranges. t3 allows any
    `vite` for every package. pnpm 12 still needs them: without them `pnpm
    peers check` reports an unmet `vite` in `t3`, `client-runtime` and
    `@consola/agent-ui`. And `@vitest/browser-playwright`,
    `@vitest/browser-preview` and `@vitest/ui` are allowed for `vitest@4`:
    Vite+ 1.8 installs Vitest 5's, and pnpm links them as optional peers of
    the Vitest 4 Consola's own packages test with, which loads them only in
    browser mode or with `--ui`, which none of their configs uses. With
    these, `pnpm peers check` reports only what it does on main (`hono` in
    `cloud-api`).
  - `publicHoistPattern: ['@effect/tsgo']`. t3 runs `effect-tsgo` from its
    repository root's `node_modules/.bin`, which pnpm puts on every package
    script's PATH. Here the root is Consola's, so `@effect/tsgo` (held by
    `vendor/t3code/package.json`) is hoisted to put its bin there.
- `biome.jsonc` ignores `vendor`, so Consola's formatter never rewrites the
  copy.
- `.github/scripts/ci-scope.mjs`: the packages under `vendor/` never get a
  job of their own in CI's per-package matrix; when any of them is affected
  (or the change checks everything) the script's `vendor` output runs the
  job below. `@consola/agent-ui` has a job of its own (`Agent UI`), for its
  browser tests and the checks of its built library, and `@consola/host` is
  checked by the per-package matrix. So is each package forked out of this
  folder (`@consola/conversation`), with its own tests, since it is not under
  `vendor/`; a change to it is a change to every copied package that imports
  it, so the `vendor` job runs too.
- `.github/scripts/check-licenses.mjs`: main's licence check reads every
  installed package's `license`. The copy brings two SDKs whose licences
  Consola cannot ship under, `@anthropic-ai/claude-agent-sdk` (Anthropic's
  terms) and `@cursor/sdk` with its platform binaries (Cursor's), so they are
  listed in `NOT_SHIPPED`, each with what installs it and what keeps it out of
  anything Consola ships (since 42.34, CON-202, `CLOSED_SOURCE_SDKS`, each with
  where it goes: the desktop installer carries the Claude Agent SDK's
  JavaScript). `@pierre/*` declare `apache-2.0` in lower case,
  which the check now reads as SPDX does, without regard to case.
- `.github/workflows/ci.yml`, job `vendor`: installs, then runs the own
  `typecheck` of every package under `vendor/t3code/packages/*` and
  `vendor/t3code/apps/*`, and their own `test`, on Linux like t3's CI, but
  for the entry packages (`--filter "!...^t3"`, every package
  that depends on the lifted server): their `test` runs a slice of the
  server's own tests, which `t3`'s `test` already runs, so every
  copied test runs once. A later entry package is left out by the same filter,
  with no change to the job.

### t3 settings not carried over

- t3's `allowBuilds` entries. Consola's `allowBuilds` is its own (pnpm 12
  fails an install on any build script it does not name, strictDepBuilds),
  and the copy adds nothing to it: no package the copied packages install has
  an install script (`preinstall`, `install`, `postinstall` or a
  `binding.gyp`), checked over `node_modules/.pnpm` after the install, so none
  of t3's entries (`bufferutil`, `utf-8-validate`, `koffi`, `sharp`,
  `objc-js`, `workerd`, `browser-tabs-lock`) applies here. The last copy
  brought none in either: its install named no new build script.
- The global `overrides` t3 uses to pin every patched package, `vite`,
  `@types/node`, `effect` and others for lockfile-free installs. Consola
  installs from its lockfile, and a global pin would move Consola's own
  packages (`vite`, `@types/node`, `yaml`). Where a copied package needed one
  edge, that edge is overridden alone (above).
- `publicHoistPattern: ['@cursor/sdk-*']`, which lets the Cursor SDK find its
  platform binary at runtime. The copied tests do not need it, and nothing
  here runs the Cursor SDK (it is never bundled into anything Consola builds).
- t3's other patches, which are for packages the copy does not install (its
  mobile, desktop and infrastructure). `electron-updater@6.8.9` is installed
  here, but as Consola's desktop's own dependency, so t3's patch for it
  stays out.
- `strictPeerDependencies`, `minimumReleaseAgeExclude`, `permissions`,
  `.pnpmfile.cjs`: install policy for t3's own repository and mobile app.
  pnpm 12.21.0 installs the copy from the lockfile without them (it reports
  "Lockfile passes supply-chain policies").

### Resolved differently from t3's lockfile

pnpm resolves the copied packages' ranges itself here. Direct dependencies
that landed on another version than t3's lockfile has, at the last copy:

- `@opencode-ai/sdk` 1.19.6 (t3: 1.15.13), `provider-opencode` (now
  `@consola/harness-opencode`, forked out), range `^1.3.15`
- `unbash` 5.1.0 (t3: 5.0.0), `client-runtime`, range `^5.0.0`
- `hast-util-to-html` 9.0.7 (t3: 9.0.5), `shared`, range `^9.0.5`
- `yaml` 2.9.1 (t3: 2.9.0), catalog range `^2.9.0` (`provider-cursor`, `shared`,
  `source-control-github`)
- in `@consola/agent-ui`, only the four dependencies kept at Consola's versions
  (above), and `@pierre/words`, from the same tarball at this package's own path

The lifted server (`t3`) names every dependency at the version t3's lockfile resolves
for its `apps/server` importer, `yaml` 2.9.0 included, and the Claude Agent
SDK's peers resolve as in t3: `@anthropic-ai/sdk` 0.93.0 (by the override
above), `@modelcontextprotocol/sdk` 1.32.2, `zod` 4.6.7. Every dependency Consola's own
packages name (`apps/*`, `packages/factory-spec`, `packages/automation-engine`,
`packages/sandbox`, `packages/cloud-contract`) resolves to the version it does on
Consola's main. The lockfile was regenerated by pnpm 12.21.0 from main's each time
main was merged in (2737c399, then e3ceb142), and compared importer by importer with
it; both times the same list below came out. What moved is
which optional peers some of them are linked with, since the copied packages bring
those peers into the workspace and pnpm links an optional peer wherever it is
present, and three transitive patch releases:

- Vite 7.3.8 now with its optional peer `lightningcss` 1.33.0, and so `@vitejs/plugin-react`
  5.1.3 and Vitest 4.1.12 over it: `apps/desktop`, `apps/website`, `apps/cloud-web`, and
  Vitest in `apps/cloud-global`, `apps/cloud-region`, `packages/factory-spec`,
  `packages/automation-engine`, `packages/sandbox` and `packages/cloud-contract`. Vite
  loads it only when a config asks for it (`css.transformer` or `build.cssMinify` set to
  `'lightningcss'`), and none of Consola's does.
- `drizzle-orm` 0.45.4 now with its optional peers `sql.js` 1.15.0 and `@types/sql.js`
  1.4.11, and so `@better-auth/drizzle-adapter` and `better-auth` 1.7.27 over it:
  `apps/cloud-global`, `apps/cloud-region` (`drizzle-orm`), `apps/cloud-web`
  (`better-auth`). Drizzle loads it only for its `sql.js` driver, which Consola does
  not use.
- `posthog-js` 1.450.0 (`apps/website`) now with its optional peer
  `preact-render-to-string` 6.6.5 (over `preact` 11.0.0-beta.0).
- `debug` 4.4.3 now with its optional peer `supports-color` 10.2.2, already in the
  workspace (`concurrently`'s), and so every desktop dependency over it: `electron`,
  `electron-builder`, `electron-updater`, `@electron/rebuild`, `@modelcontextprotocol/sdk`,
  `react-markdown`, `remark-gfm`, `wait-on` and `@vitejs/plugin-react` (`apps/desktop`,
  `apps/cloud-web`). `debug` reads it only to colour its output. This one is new with
  pnpm 12: on pnpm 10 the lift left `debug` without it.

Each is a new snapshot key for the same package version. The three patch releases
are dependencies of dependencies that the copy also installs at a newer patch, which
pnpm 12 settles on where pnpm 10 had kept both: Vite 7.3.8's `postcss` 8.5.26 → 8.5.33
(and its `nanoid` 3.3.18 → 3.3.20), and `@types/hast` 3.0.4 → 3.0.5 under the desktop's
markdown (`react-markdown`, `rehype-raw`, `rehype-sanitize` and the `hast-util-*`
packages). `@jridgewell/trace-mapping`'s `@jridgewell/sourcemap-codec` stays at 1.5.5,
as on main.

**At the last copy**, the lockfile was regenerated by pnpm 12.21.0 from main's
(`d6939cbc`) and compared importer by importer with it. Every dependency Consola's own
packages name resolves to the version it does on main. What moved is again only
which optional peers some are linked with, as Vite+ 1.8.0 and the chat's new
dependencies bring them into the workspace:

- Vitest 4.1.12 now with Vite+ 1.8.0's `@vitest/browser-playwright`,
  `@vitest/browser-preview` and `@vitest/ui` 5.1.1 as optional peers:
  `apps/cloud-api`, `apps/cloud-web`, `apps/desktop`, `packages/automation-engine`,
  `packages/factory-spec`, `packages/runner-protocol` and `packages/sandbox`. Vitest 4
  loads them only in browser mode or with `--ui`, which none of those configs uses
  (`peerDependencyRules`, above).
- `oxlint` 1.94.0 and `@cloudflare/oxlint-config` (the root) now with their optional
  peer `vite-plus` 1.8.0. Oxlint loads it only to read a Vite+ config's `lint` field;
  Consola's config is `oxlint.config.mts`, and `pnpm run lint` passes as on main.
- `zustand` 5.0.11 (`apps/desktop`) now with its optional peer
  `use-sync-external-store` 1.7.0, which the chat's dependencies (`@base-ui/react`,
  `@legendapp/list`, `@tiptap/react`) install.

## Tests

Every copied package's `typecheck` passes (`pnpm run typecheck:vendor`, 38 packages,
at the last copy). Its `test` passes on Linux (CI). On macOS a few of t3's tests in
these packages fail, as they would in t3 (t3 tests on Linux), and one, in
`source-control-github`, fails on any OS when `GH_TOKEN` is set. At the last copy,
each was run again on main's copy (`d51d8c47`) beside it: those that fail there too
are marked "also at `d51d8c47`"; the three that are new tests were checked on this Mac
for their cause, not yet on Linux:

- `shared` `src/shell.test.ts`, "captures values when the profile replaces
  PATH and a DEBUG trap echoes commands": it copies `/usr/bin/printenv` into a
  temporary folder and runs the copy, which macOS kills as it starts
  (SIGKILL; the copy is an Apple platform binary). Also at `d51d8c47`.
- `shared` `src/Net.test.ts`, "findAvailablePort skips a port a LAN listener
  holds for wildcard host" `"0.0.0.0"` and `""`, two tests, new at
  `c1bc3845`: with a listener on the machine's LAN address, they expect a
  wildcard bind of the same port to fail, as Linux refuses it. macOS lets
  `0.0.0.0` bind a port a more specific address holds, so the port reads as
  free. On a machine with no LAN address they are skipped.
- `shared` `src/threadLinks.test.ts`, "rewrites the prose link after deeply
  nested quotes", new at `c1bc3845`: 6,000 nested block quotes overflow V8's
  default stack in `unist-util-visit-parents` on this Mac (Apple silicon);
  the same input passes with `node --stack-size=3000`. t3's CI runs it on
  Linux x64.
- `provider-fx` `src/server/skills.test.ts`, two tests: they compare paths
  under the temporary folder, which macOS reaches through the `/var` →
  `/private/var` symlink. They pass with `TMPDIR` set to its real path. Also
  at `d51d8c47`. The package has left this folder since (`packages/harness-fx`,
  "Forked out of this folder"), and they fail there the same way.
- `source-control-github` `src/server/GitHubRest.test.ts`, "reports a gh
  timeout as a timeout and does not cache it", fails when `GH_TOKEN` is set in
  the environment, on any OS. Also at `d51d8c47`.

The packages the lifted server files brought in fail on macOS in the same way:

- `ssh` `src/tunnel.test.ts`, two tests: "names missing gzip after verifying
  with sha256sum" and "… with shasum" expect `tar -xzf` to fail without
  `gzip` on the PATH, as GNU tar does; macOS's bsdtar decompresses by itself.
  Also at `d51d8c47`, where two more failed on a Mac with Node from nvm
  ("a reconnect from an older client keeps a newer managed server running"
  and "a newer client still replaces an older managed server", which need
  `node` on a bare shell's PATH); at `c1bc3845` both pass. At `d51d8c47` all
  84 passed on Linux (Node 26.13.1 in Debian bookworm, as a non-root user).
  `tailscale` and `issue-tracker-jira` pass everywhere.

### The lifted server's tests

They live in `apps/server/`, and `pnpm --filter t3 test` runs
them all (51 files, 1,673 tests at `c1bc3845`); the Claude ones (16 files, 725 tests) were the
`provider-claude` entry package's own run until 42.11 (CON-179) removed that package: 15 of them run in
`@consola/harness-claude` now (`pnpm --filter @consola/harness-claude test`, "Forked out of this
folder", above), and the replay fixtures' one here, in `t3`'s run;
`pnpm --filter @t3tools/provider-codex test` runs the Codex ones (20 files, 550
tests, below) and `pnpm --filter @t3tools/server-orchestration test` the
ingestion and projection ones (15 files, 398 tests, below). On macOS at the last
copy: Claude 722 pass, 1 skipped and the two `ClaudeSkills` failures below (also at
`d51d8c47`); Codex 549 pass and 1 is not run here; the orchestration's 398 all pass.
The per-file counts below are `d51d8c47`'s. The entry packages' scripts run the server's own Vitest,
because the server's `vite-plus` is a different install from an entry
package's (`yaml` 2.9.0 against 2.9.1), and test files register with the
runner of the install they import. CI runs them once, in the server.

**Claude.** All 16 lifted test files run; nothing of Claude's is listed as
"not run here", since everything they need was lifted with them (the orchestrator, its SQLite
persistence on `node:sqlite`, the fake Claude CLIs they write). 657 tests,
all passing on Linux. On macOS one is skipped by t3's own condition,
`ClaudeCapabilitiesProbe.test.ts` "starts a Bash launcher that calls an
exported function in the probe's workspace" (`skipIf` not Linux). They need
no `claude` on the PATH and no Claude login: they pass with `env -i` and a
PATH of Node and `/usr/bin:/bin` only.
`ClaudeAdapterV2.test.ts` runs all 474 of its tests (none is skipped on
macOS or Linux), `ClaudeAgentSdkQueryRunner.test.ts` 26, and
`ClaudeReplayFixtures.integration.test.ts` 40 (one per Claude fixture
variant, 35, and five of its own).

On macOS, with the default `TMPDIR`, two `src/provider/Drivers/ClaudeSkills.test.ts`
tests fail, as they would in t3: "merges plugin enablement and selects
installs in native registry order" compares paths under `/var`, which macOS
resolves to `/private/var` (the `provider-fx` case above), and "gives a synced
namespace to an installed plugin, then the first synced row" makes both
`pstack` and `PSTACK` folders, which a case-insensitive volume (macOS's
default) refuses. Both pass with `TMPDIR` on a case-sensitive volume reached
by its real path. The `ClaudeAgentSdkQueryRunner` "Claude CLI process" tests
print Node's `MaxListenersExceededWarning` twice: the Claude Agent SDK adds an
`exit` listener per message read (`waitForExit`).

**Codex.** 20 test files, 511 tests, upstream's own counts (the files are
byte-identical): `CodexAdapterV2.test.ts` 210, `CodexChatGptAuth` 56,
`codexUsage` 45, `CodexInstallation` 41, `CodexTextGeneration` 34,
`CodexReplayFixtures.integration` 26 (24 fixture variants and two of its
own), `codexUsageLimits` 20, `CodexDriver` 19, `codexLaunchArgs` 11,
`CodexMcpElicitation` 9, `CodexHomeLayout` 9, `CodexProvider` 7,
`CodexManagedErrors` 6, `CodexDeveloperInstructions` 5,
`CodexManagedRuntime` 4, `CodexChatGptModels`, `CodexChatGptSessionLock`,
`CodexThreadRevert` and `codexModelCatalog` 2 each, `codexModelOptions` 1.
510 pass and one is not run here, on macOS and on Linux; the output is
clean. They need no `codex` binary and no login (fake app-server peers and
recorded transcripts).

Not run here: `CodexManagedRuntime.test.ts` "managed Codex primary account
shares home state without routing owned tokens through ambient CLI
overrides". It runs t3's `src/bin.ts` as a child process for the managed
ChatGPT token helper, and `bin.ts` is not lifted (see "Known runtime gaps").
The test file is not edited; `apps/server/vitest.config.ts`
(`NOT_RUN_HERE`) skips that one test by name, in `t3`'s test and in
`provider-codex`'s, and the file's other three run. The skip shows as one
skipped test. Without it, the test fails with `Cannot find module …/bin.ts`.
Since 42.12 the file runs with Codex's other tests in `@consola/harness-codex`,
whose `vite.config.ts` holds `NOT_RUN_HERE`; the server's config skips nothing.

**Ingestion and projection.** 15 test files, 373 tests, all passing on macOS
and on Linux, upstream's own counts (the files are byte-identical):
`RunExecutionService` 83, `ProviderSessionManager` 74, `ProjectionStore` 62,
`ProviderEventIngestor` 32, `ProviderCommitBatch` 26, `ProjectionRecovery` 21,
`WireProjection` 18, `ThreadLiveEventCoalescer` 16, `assistantStreaming` 16,
`SubagentProjection` 12, `ProjectionSettlement` 6, `ProjectionMaintenance` 3,
`ProjectionControlReads` 2, `EventSink` 1, `ProviderReplayHarness` 1. They need
t3's SQLite, which works here: it is `node:sqlite`, lifted with the
orchestrator. Nothing in them is skipped or listed as "not run here". Output is
clean. The full `t3` run was 51 files and 1,541 tests at `d51d8c47`, and is 51 files
and 1,673 tests at `c1bc3845` (macOS: 1,669 pass, two skipped, the not run here and
t3's Linux-only probe test, and the two `ClaudeSkills` failures above).

## The last re-sync

This was done once more, for `c1bc3845`, and is not done again ("This is the last
copy", above). It is kept as the record of how the last copy was made.

The same paths were copied from the newer commit over these, with the closure
computed again (new `workspace:` dependencies join it: `issue-tracker-jira`), the
changes listed under "Local changes" re-applied, and t3's catalog,
`patchedDependencies` and the overrides above compared with `pnpm-workspace.yaml`.
The chat view's React, React types and Playwright stayed at Consola's versions
("Dependencies at Consola's versions, not t3's", under "The chat view").

For the lifted server files, the walk started again from every seed (under "Lifted
by Consola", and each later lift's): the imports, `new URL(…, import.meta.url)` and
`vi.mock` paths in the newer `apps/server`, the closure copied over `apps/server/`
(with t3's `tsconfig.json`), the files that left it deleted, and the `t3`
manifest's dependencies compared with t3's lockfile ("The last copy of the lifted
tree").

Then everything Consola wrote down about t3's was audited against the newer source:

- [x] **The CLI-credentials guard.** `packages/host/src/runtime/credentials.ts`: the
  login files (`.credentials.json`, `auth.json`) and the hosts its HTTP client refuses
  (`api.anthropic.com`, `opencode.ai`, `api.openai.com`, `auth.openai.com`) are
  unchanged; the drivers' sources name no new login, token or usage API. What is new
  is t3's own gate: a driver reads a CLI's login only with usage access (Claude's
  reset credits and organization id, OpenCode Go's key, Grok's account), and the
  guard now creates every driver with it refused. The CLI variables the host's tests
  clear (`CLI_VARIABLES`, `CLI_VARIABLE_PREFIXES` in
  `packages/host/src/testing/machine.ts`) need nothing new: the drivers and the
  install probes read no new config, login or install variable, and t3's new
  `T3CODE_FEATURE_FLAGS` is under the `T3CODE_` prefix.
- [x] **`NOT_RUN_HERE`.** `apps/server/vitest.config.ts`'s one name still names a
  test, "managed Codex primary account shares home state without routing owned
  tokens through ambient CLI overrides" (now one of four variants of an
  `it.live.each`, of which only it starts `bin.ts`), and it still fails without
  the skip (`Cannot find module …/bin.ts`). `packages/provider-opencode/vitest.config.ts`
  is gone with the OpenCode edit.
- [x] **The reproduced `ws.ts` helpers** ("The host RPC server lift"): each range
  was diffed and the lines updated. `readSettingsClient` now also reads
  `httpUsageLimitSources`, and every socket gets t3's heartbeat
  (`socketHeartbeat.ts`, lifted); the host follows both, and the handlers' changes
  listed there.
- [x] **The t3 versions**: `T3_SERVER_VERSION`, `T3_APP_VERSION` and
  `apps/server/package.json`'s `version` are 0.1.13.
- [x] **"What each entry reaches"**: walked again (the table under
  `server-orchestration`). No new path to `@cursor/sdk`: the same entries reach it,
  through the same chain.
- [x] **The provider test globs**: the three selections are still disjoint and
  together still all 51 lifted test files (`vp test list --filesOnly`).
- [x] **The OpenCode local edit**: dropped, since t3 gives that read a seam (usage
  access). See "Local changes".
- [x] **The Apple `.glb` exclusion**: the same five models, still excluded, and
  `sources.json` still names no redistribution licence.
- [x] **The pins**: React 19.2.4, its types 19.2.10 and 19.2.3, and Playwright 1.62.1,
  where Consola's packages are (t3: 19.3.0, `~19.3.0`, 1.64.1).
- [x] **The licence lines**: all 34 copied `package.json` files, `issue-tracker-jira`
  included, carry `"license": "MIT"`.
