# AGENTS.md

This file guides coding agents working in `packages/harness-core`
(`@consola/harness-core`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/harness-core`.

## What it is

What every harness builds on: the contract a harness implements (sessions,
turns, events, settings, and the optional MCP app methods: list tools, call a
tool, read a resource) and the code each one runs on. It is t3code's
`provider-core`, with the harness parts of t3's `contracts` and every helper of
`shared` that more than one harness imports (or a harness and the
orchestration), forked out of the last copy of t3 (at t3's `c1bc3845`) by
42.3 (Linear CON-171) of project 42 ("The t3 fork"). Every harness package
(`harness-*`, from 42.6 on) imports it; the host registers them over it; the
orchestration (42.14) turns their events into the thread's record.

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code, and a
contract other people build against (root `AGENTS.md`, "Licensing").

## Two sides

- **The contract side**, every file outside `src/server/` and `src/testing/`.
  It does no I/O and loads in a browser:
  - `@consola/harness-core` (`src/index.ts`, every file below from `contracts`):
    a provider's snapshot (`ServerProvider` and its parts,
    `serverProvider.ts`), its instances (`providerInstance.ts`: config,
    environment, usage access), setup and sign-in (`providerSetup.ts`), runtime
    and policy (`providerRuntime.ts`, `providerPolicy.ts`), models
    (`model.ts`: capabilities, option descriptors, defaults per driver), usage
    and its limits (`usage.ts`, `providerUsageLimits.ts`,
    `usageLimitSourceId.ts`), the ACP registry's shapes (`acpRegistry.ts`), and
    the settings: the forms (`makeProviderSettingsSchema`, `secretSetting`,
    `makeBinaryPathSetting`, the `providerSettingsForm` annotations), Claude's
    and Codex's settings (`ClaudeSettings`, `CodexSettings`; Antigravity's left
    for `harness-antigravity`'s `settings` in 42.13) and `ProviderHostSettings`
    (below).
  - `@consola/harness-core/client` (`src/client.ts`): a harness's labels, icon
    and settings form (`defineProviderClient`, `makeProviderClientRegistry`),
    which each harness's own `client` subpath builds on.
  - `@consola/harness-core/modelShortName`: a model's short name.
  - `@consola/harness-core/shared/<module>` (`src/shared/`): `shared`'s helpers
    that do no I/O, each an entry point of its own: model selections and
    options (`model.ts`), tool output and activity (`toolOutput.ts`,
    `toolActivity.ts`, with Consola's own `commandDescription`: what an agent
    says a command is for, as a title), the text a tool row shows for its output
    (`toolOutputText.ts`, client-runtime's `dynamic_tool` case of
    `turnItemOutputText`, moved here by 42.24, CON-192, so
    `@consola/conversation-client` and `@consola/harness-pi`'s adapter test
    read one copy), skill mentions (`composerInlineTokens.ts`), media
    previews (`mediaPreview.ts`, `image.ts`, `video.ts`), assistant citations,
    `semver.ts`, `cliArgs.ts`, `cliRelease.ts`, `schemaJson.ts`, `Struct.ts`,
    `KeyedLock.ts`, `hostClassification.ts`, `windowsSystem.ts`, and the rest
    listed below. `textScan.ts` is Consola's own: scans of text that take
    time in proportion to its length (a run trimmed from an end, a last word,
    `mcp__<server>__<tool>`), each standing for a regular expression that
    backtracked on a long run, which CodeQL reports (42.52, CON-220). Text a
    tool, a provider or a person wrote is read with these, or with a regular
    expression that cannot backtrack, never with a run anchored to the end
    (`/[./_-]+$/`) or two quantifiers that can take the same characters.
- **The server side**, `src/server/`, Node code: the adapter contract
  (`ProviderAdapter.ts`, `ProviderAdapterV2`, with the MCP app methods), the
  driver contract (`driver.ts`, `adapterDriver.ts`), the host's port
  (`ProviderHost.ts`), ids (`IdAllocator.ts`), MCP sessions, snapshots and
  their probes, maintenance (finding and updating a CLI), text generation,
  usage, and `shared`'s Node helpers harnesses share: `HostProcess.ts`,
  `shell.ts`, `AgentScope.ts` (the agent process scope the orchestration hands
  each adapter), `nodeRuntime.ts`, `atomicWrite.ts` with `symlink.ts`,
  `nodeSqliteClient.ts`, `envTrampoline.ts`, `Net.ts` and `PtyAdapter.ts`;
  from `provider-acp`, `posixProcessTree.ts`, a Linux process tree read from
  `/proc` (who a process is, its children, a signal to one), which the ACP
  session runtime and the lifted server's record of the CLI processes it
  spawns both read; and the server's files a harness and the server share
  (below, "From t3's server"). Each file is an entry point of its own:
  `@consola/harness-core/server/<file>`, as `@t3tools/provider-core/server/<file>`
  was.

A browser reads the contract side only. `conversation-client` (42.24) may read
this package's root, `client` and `shared/` entry points, never `server/`, and
every browser build Consola makes refuses `@consola/harness-core/server/…` as
it refuses a closed-source SDK, naming the file (`browserBundleGuard`,
`tools/closed-source-sdks.mjs`), so nothing a browser bundles reaches the Node
side.

### What a harness reads of the host's settings

`ProviderHost.settings` (and a usage scan's `settings`) hands a harness
`ProviderHostSettings`, never the server's whole `ServerSettings`: the
configured instances, whether it checks for updates, the four fields that set
its health refresh (`backgroundActivity`, its legacy profile and intervals),
the model favorites and preferences the ACP registry discovers models by, and
when Claude compacts an idle thread (`compactIdleThreads` and `idleCompaction`,
read by `resolveIdleCompaction` with the instance's own `idleCompaction`; 42.11,
CON-179, with `IdleCompactionMode`, `LegacyCompactIdleThreads` and
`globalIdleCompaction`). `contracts`' `ServerSettings` takes those ten fields from
`ProviderHostSettings.fields`, so the two cannot drift and the server's
settings satisfy the view. `DEFAULT_PROVIDER_HOST_SETTINGS` is its default, for
tests. A harness that needs another of the server's settings adds the field
here, taken by `ServerSettings` the same way.

### What a harness asks of its host

`ProviderHost` (`src/server/ProviderHost.ts`) is the host's port, which t3's
server fills (`provider/ProviderHostLive.ts`) and a test fills with
harness-testing's `TestProviderHost`: its folders (`paths`), its settings
(above), where an attachment's file is (`resolveAttachmentPath`,
`resolveExtractedTextPath`), its credentials and compatibility policy, and,
each optional, a server's readiness (`awaitServerReady`), the count of running
agents that attributes a local server to its thread (`trackAgent`, with
`AGENT_THREAD_ENV`, the variable an agent's jobs inherit), the save of an MCP
app's `ui://` document (`snapshotMcpApp`, the orchestration's; without it a
harness draws no app) and a native process table (`processIdentities`; without
it a harness reads `ps`). A harness that reaches into the server turns that
reach into a member here, or into one of the server's services this package
declares (`ProviderInstallationGate`, `ProviderProcesses`), never into an
import of the server.

### Where a turn runs

`ProviderAdapterV2RuntimePolicy` (`src/server/ProviderAdapter.ts`) carries
the folder a turn runs in (`cwd`) and, when that is a worktree of the
project rather than its root, the project's root beside it (`projectRoot`,
which the orchestration's `RuntimePolicy` sets from the thread's
`worktreePath`). The person trusts the root, not the worktree, whose branch
may hold commits they never saw, so an adapter whose CLI can load a
project's configuration (settings, hooks, MCP servers) from another folder
than `cwd` loads it from `projectRoot`: Claude's adapter passes it as the
SDK's `projectConfigRoot` (`packages/harness-claude/AGENTS.md`). A turn in
the root names none.

`ClaudeSettings` (`src/settings.ts`) holds two hidden fields a host sets on an
instance, never shown in the settings form: `settingSources` (which of Claude
Code's setting sources a session loads) and `disallowedTools` (Claude Code
tools its sessions never offer; the machine host turns off `EnterWorktree` and
`ExitWorktree`).

## Where each file came from

Names, tags and schemas are t3's, unchanged but where listed here. 42.51 (CON-219) gave t3's names in it Consola's: identifiers and constants (`CONSOLA_MCP_TOOLS`, `CONSOLA_ORCHESTRATION_INSTRUCTIONS`, …), file names (`shared/consolaMcpToolPresentation.ts`), environment variables, messages and the instructions an agent is given. What keeps t3's name keeps it for a reason (root `AGENTS.md`, "The packages forked out of t3code"): above all the MCP server t3's adapters give an agent (`t3-code`) and its tools (`t3_thread_send`, …), which models are taught and records hold. So do the credential owner `"t3"` on the wire (`credentialOwner`, which a client of t3's reads) and the variables t3's copied packages read in the same process until 42.54 (CON-222) (`T3CODE_FEATURE_FLAGS`, `T3CODE_TELEMETRY_ENABLED`, `T3CODE_RELEASE_BASE_URL`), whose renaming is left for later.

- **From `provider-core`, whole** (`git mv`, its history follows): `client.ts`,
  `modelShortName.ts` and `server/`, with their tests.
- **From `contracts`, whole:** `acpRegistry.ts`, `model.ts`,
  `providerInstance.ts`, `providerPolicy.ts`, `providerRuntime.ts`,
  `providerSetup.ts`, `providerUsageLimits.ts`, `secretReference.ts`,
  `usageLimitSourceId.ts`, with the tests of three (`acpRegistry`,
  `providerInstance`, `providerSetup`). The parts of `model.ts`,
  `providerInstance.ts`, `providerPolicy.ts` and `providerRuntime.ts` that the
  wire names (`ProviderInstanceId`, `ProviderDriverKind`, `ModelSelection`,
  the runtime and approval modes, token usage) went to `@consola/conversation`
  in 42.2; these files hold the rest and import those from there.
- **From `contracts`, the part a harness names** (the rest stays in
  `contracts`, which imports what moved from here): `settings.ts` (the forms,
  the built-in harnesses' settings, background activity, model favorites and
  preferences, branch naming, agent feedback, `ProviderHostSettings`,
  `ServerSettingsError`), `server.ts`, as `serverProvider.ts` beside
  `src/server/` (`ServerProvider` and its parts, a provider's runtime mode
  limit), `usage.ts` (a usage source and its token totals), `background.ts`
  (`BackgroundScope`), `git.ts` (`TextGenerationError`), `provider.ts`
  (`ProviderMcpSignInError`), `pullRequestReviewGuide.ts` (what text
  generation returns for a review guide), `resourceTelemetry.ts`
  (`ShellEnvironmentPatch`) and `settingsSecretValue.ts` (`SettingsSecretValue`,
  `settingsSecretLiteral`).
- **From `shared`**: every helper a harness imports that more than one
  harness uses (or a harness and the orchestration), with what it reaches. One
  copy each, so the harness forks (CON-175 to CON-181) and the orchestration
  (CON-182) all read the same, Effect references included (`AgentScope`, which
  the orchestration provides and the adapters read). Under the same file
  names, in `src/shared/` when it does no I/O, else `src/server/`:
  - whole: `model`, `toolOutput`, `toolActivity`, `schemaJson`, `cliRelease`,
    `KeyedLock`, `Struct`, `Array`, `hostClassification`, `mediaPreview`,
    `video`, `grepOutput`, `windowsSystem`, `semver`, `cliArgs`,
    `oauthCallback`, `consolaMcpToolPresentation`, `backgroundActivitySettings`,
    `appImageRuntimeEnv`, `relaySigning` (in `shared/`); `HostProcess`,
    `shell`, `AgentScope`, `nodeRuntime`, `atomicWrite`, `symlink`,
    `nodeSqliteClient`, `envTrampoline`, `Net`, `PtyAdapter` (in `server/`);
  - the part a harness or `provider-core` reads (the rest stays in `shared`,
    which imports what moved from here): `assistantCitations`,
    `composerContextReferences` (the attachment-only prompt),
    `composerInlineTokens` (`SKILL_MENTION_PATTERN`), `git` (branch names),
    `htmlRender` (`HTML_RENDER_TOOL_NAME`, `HtmlRenderReference`), `image`,
    `observability` (`errorTag`, `causeErrorTag`, `routineSpan`),
    `orchestrationV2PendingBackgroundWork` (`backgroundWorkHoldsCompletion`),
    `path` (`foldLatinDiacritics`), `usageLimits` (`exhaustedUsageWindow`).
    What both halves read is defined here once and exported, and `shared`
    imports it: the citation link format (`CITATION_PROTOCOL`,
    `CITATION_HREF_PREFIX`, `MAX_CITATION_HREF_LENGTH`, `CITATION_LINK`), the
    skill mention pattern (`SKILL_MENTION_SOURCE`) and `ROUTINE_ATTRIBUTE`.
  - with the tests of those that moved whole (`model`, `toolOutput` and its
    MCP app cases, `toolActivity`, `schemaJson`, `cliRelease`, `KeyedLock`,
    `hostClassification`, `video`, `grepOutput`, `semver`, `cliArgs`,
    `relaySigning`, `consolaMcpToolPresentation`, `AgentScope`, `nodeRuntime`,
    `atomicWrite`, `nodeSqliteClient`, `Net`, `shell`). `shell.test.ts`'s case
    that decodes a desktop telemetry message, which is `contracts`', stayed in
    `shared` as `shellEnvironmentMessage.test.ts`.
  - left in `shared`, each for the one harness that uses it to take:
    `generatedImageMarkdown` (below), and the test kits
    `testing/symlinks` and `testing/gitRepositoryEnv`, which are
    `harness-testing`'s (42.6, CON-174). `mcpResponsePayloads`, ACP's, went
    to `harness-acp` (42.7, CON-175). Muse and Cursor took theirs as they
    forked (42.10, CON-178): `orchestrationTiming`'s `formatDuration` is
    `harness-muse`'s (`shared` keeps `deriveSubagentElapsedMs`, which t3's
    views read), and `usageLimits`' `CURSOR_USAGE_WINDOWS` is on
    `harness-cursor`'s client side, which `shared` imports. `codexAuthHandoff`
    and `providerAuthReturnUrl`, Codex's, went to `harness-codex` (42.12,
    CON-180), and `claudeCompaction` to `harness-claude`'s `client` entry
    (42.11, CON-179). `generatedImageMarkdown` stays in `shared`: it reads the
    chat's Markdown pipeline, so Codex's adapter asks the host for it
    (`ProviderHost.appendGeneratedImageEmbeds`, below).
- **From `provider-acp`** (42.7, CON-175, when it became `harness-acp`):
  `server/posixProcessTree.ts`, the POSIX process tree reader that was in its
  `server/AcpSessionRuntime.ts` (`makePosixProcessTreeController`,
  `posixProcessIsZombie`, the Linux `/proc` reader), with its types renamed
  `PosixProcessIdentity` and `PosixProcessTreeController` (t3's began with
  `Acp`) and its refusal of a platform its own error,
  `PosixProcessTreeUnsupportedError` (t3's was the ACP runtime's
  `AcpProcessGroupTerminationError`, which `harness-acp` still throws). Two
  read it: `harness-acp`'s session runtime and the lifted server's
  `process/providerProcesses.ts`, which the adapters' shared infrastructure
  reads and which provides `ProviderProcesses` (below) to Claude's adapter.
  `posixProcessTree.test.ts` is new.
- **From t3's lifted server** (42.12, CON-180, when Codex became
  `harness-codex`): what Codex's adapter reached in the server and Claude's
  reaches too, one copy each, the same as Claude's fork (42.11, CON-179) takes
  where both need one: whole, `server/ProviderTextDeltaCoalescer.ts`,
  `server/resetCreditCoordinator.ts` and `server/ProviderCredentialStore.ts`;
  split, the part a harness names (the server keeps the rest and re-exports
  it), `server/ServerSecretStore.ts` (the store's contract and errors),
  `server/ServerEnvironment.ts` (`ServerEnvironmentIdentity`),
  `server/providerEventLogging.ts` (which provider events a log keeps, and how
  large one record may be, from `provider/EventNdjsonLogger.ts`),
  `shared/mcpElicitation.ts` (the answer to an MCP elicitation, from
  `provider/CodexMcpElicitation.ts`, whose Codex part went to
  `harness-codex`), `server/compatibility.ts`'s `brokenRuntimeError`, and
  `server/ProviderHost.ts`'s `AGENT_THREAD_ENV` and `AgentCommandStopWatcher`
  (from `preview/PortScanner.ts`); from `shared`'s `preview.ts`,
  `shared/preview.ts` (`isLoopbackHost`). **New ports**, which the host fills
  (t3's `ProviderHostLive.ts`): on `ProviderHost`, `snapshotMcpApp` (the
  orchestration's store a harness hands an MCP app's `ui://` document to) and
  `discardMcpApp` (one a settled row will not show), `watchAgentCommandStops`,
  `appendGeneratedImageEmbeds` and `webAppUrl`, each optional; and
  `server/ProviderAnalytics.ts`, a harness's product events, which a harness
  reads optionally and no Consola host fills. Their keys start with
  `@consola/harness-core/`.
- **From t3's lifted server, with `harness-claude`** (42.11, CON-179): the rest
  of the server's files Claude's adapter read that the server, or another
  harness, reads too (the four above both forks needed are one copy). Whole
  (`git mv`): `provider/ProviderInstallationGate.ts`, `processRunner.ts` and
  `provider/model-manifest.json`, into `src/server/`; their keys renamed
  (`@consola/harness-core/server/ProviderInstallationGate`, `…/processRunner`)
  and every importer in the server and the host pointed here. The part a
  harness reads (the rest stays in the server, which imports or re-exports it
  from here): `server/ProviderProcesses.ts` (the `ProviderProcesses` reference
  of `process/providerProcesses.ts`, which still provides it) and
  `server/modelManifest.ts` (the model manifest's catalog schemas,
  `resolveProviderCatalog`, the bundled manifest and its catalogs, of
  `provider/ModelManifest.ts`, which keeps the whole manifest, its
  compatibility policies and Claude's adapter check). One more port on
  `ProviderHost`, `processIdentities` (`ProviderHostProcess`: the desktop's
  native process monitor, which t3's `ProviderHostLive.ts` fills when there is
  one).
- **`src/testing/`**: copies of `shared`'s test setup files, which t3's root
  test config ran for `provider-core` (`longTempDir.ts`, `providerEnv.ts`,
  `gitEnv.ts` with `gitRepositoryEnv.ts`) and of `symlinks.ts`, which tests
  read. `shared` keeps its own, which other packages' tests use.
- **Changed:** every Effect key starts with `@consola/harness-core/` (t3's
  were `@t3tools/provider-core/…`, `@t3tools/shared/HostProcess/…`,
  `@t3tools/shared/shell/…`, `@t3tools/shared/AgentScope…`,
  `@t3tools/shared/Net/…`, `@t3tools/shared/nodeSqliteClient/…`,
  `@t3tools/shared/PtyAdapter` and `t3/provider/DeferringFailedCheck`); a key
  names a service in the Effect context and never travels, and every reader
  and provider of one (the orchestration's `AgentScope` included) imports this
  copy. `ProviderHost`'s settings are `ProviderHostSettings` (above).
  `contracts`' `server.ts` became `serverProvider.ts`, so it does not sit
  beside `src/server/`. `usageLimits.ts`' `exhaustedUsageWindow` names its
  parameter `usageWindow` (t3's `window`, which reads as the global).
- **From the lifted server, for 42.13** (CON-181, `harness-antigravity`), what
  Antigravity shares with the server's other files: `brokenRuntimeError` (its
  `provider/providerCompatibility.ts`, which re-exports it for Codex's adapter
  and the adapter registry) in `server/compatibility.ts`, beside
  `brokenVersionDetail`; and `TOOL_SEARCH` and `TOOL_CALL`, the names of the
  tools a deferring MCP client finds and calls t3's tools by (its
  `mcp/McpToolExposure.ts`), in `server/mcpSession.ts`, beside
  `McpToolExposureMode`. `AntigravitySettings`, with its auth methods, left
  `settings.ts` for `harness-antigravity`'s `settings`.

What the orchestration used of the rest of `contracts` and `shared` moved into
it in 42.54 (CON-222, its `src/contracts/` and `src/shared/`), before 42.56
(CON-224) removed the copy.

## How it is imported

Every harness and everything that reads a harness's shapes imports it:
`@consola/orchestration`, `@consola/conversation-client`,
`@consola/conversation-ui`, `@consola/host`, `@consola/harness-testing` (whose
test provider host is this package's `ProviderHost`) and the harnesses forked
out of t3 (`@consola/harness-acp` and the four ACP harnesses on it,
`@consola/harness-grok`, `harness-kiro`, `harness-fx` and
`harness-acp-registry`, `@consola/harness-opencode` and `harness-pi`,
`@consola/harness-muse` and `harness-cursor`, and `@consola/harness-claude`,
`harness-codex` and `harness-antigravity`, the last three out of t3's lifted
server). Each depends on it (`"@consola/harness-core": "workspace:*"`). t3's
copied packages did too, as did `client-runtime` and `@consola/agent-ui`'s copy
of t3's chat until 42.55 (CON-223) removed both.

A browser reaches it through `@consola/conversation-client` (42.24, whose
boundary test admits its root, `client`, `modelShortName` and `shared/`
entries alone) and through each harness's `client` subpath, which reads
`client`: all of it the contract side ("Two sides", above). Until 42.55
(CON-223), t3's `client-runtime` and `shared` reached it in a browser too, in
`agent-ui`'s copy of t3's chat.

In project 42's order, `harness-testing` (42.6, CON-174,
`packages/harness-testing/AGENTS.md`) came first among the harness packages: it
imports this package and the wire alone, and its `TestProviderHost` holds
`ProviderHostSettings` (`DEFAULT_PROVIDER_HOST_SETTINGS` unless a test hands
others). Then `harness-acp` (42.7, CON-175, `packages/harness-acp/AGENTS.md`),
the shared adapter the ACP harnesses build on, importing only this package,
`conversation` and `acp-protocol`. Then the four ACP harnesses on it (42.8,
CON-176: `harness-grok`, `harness-kiro`, `harness-fx`, `harness-acp-registry`),
the ACP registry's `learnedModelOptions` reading `ProviderHostSettings`; and
OpenCode's and Pi's (42.9, CON-177: `harness-opencode`, `harness-pi`),
importing only this package and `conversation`. Next are the other harnesses
(CON-178 to CON-181), each importing only this package,
`conversation`, its protocol and, for the ACP ones, `harness-acp`, whose tests
run on `harness-testing`. A harness's `client` subpath
imports this package's contract side only, so a browser can read it. A harness
that reaches into t3's server turns that reach into a port here that the host
fills ("What a harness asks of its host"): `harness-codex` (42.12, CON-180)
reads the attachments, the MCP app store (`snapshotMcpApp`, `discardMcpApp`),
the image embeds and the command stops through `ProviderHost`, and its
ChatGPT sign-in the secret store, the environment identity and the analytics
port ("Where each file came from"); `harness-claude` (42.11,
`packages/harness-claude/AGENTS.md`) did the same for Claude's adapter, which
read the server's config, settings, attachment store, process runner, port
scanner and MCP app snapshot.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- no file, tests included, imports another workspace package than
  `@consola/conversation` (no `@consola/*`, no `@t3tools/*`), nothing outside
  `src/`, and no SDK; `package.json` has two dependencies, `effect` and
  `@consola/conversation`;
- the contract side imports only the modules of `effect` it uses
  (`CONTRACT_EFFECT_MODULES`, fourteen today: none does I/O of its own, while
  some others do, `effect/http/FetchHttpClient` calling `fetch`; the test
  fails on a listed one the side no longer uses), `@consola/conversation` (and
  its entry points) and other contract-side files: never `src/server/`, never
  a Node builtin, and it refers to no global that reaches the machine
  (`MACHINE_GLOBALS`, the list `conversation`'s test keeps; of `Date`, only
  `Date.parse` and `Date.UTC`, which read no clock). The client entry point
  and the root reach nothing else;
- the server side may also import Node's builtins, by their `node:` names;
- no source file imports a test or `src/testing/`;
- every Effect key it declares starts with `@consola/harness-core/`;
- `src/index.ts` holds only `export … from` of contract-side files, and every
  entry point in `package.json` is a source file: `./server/*` the server
  side's, the others the contract side's.

Tests (and `src/testing/`) may reach the machine and import the package's
`devDependencies`.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` (a root devDependency) for types:

- `vite.config.ts` keeps what t3's root config gave `provider-core`: t3's test
  settings (a node environment, 60 s timeouts, the timers it fakes, no
  retries) and its setup files, from `src/testing/`;
- `tsconfig.json` extends the root's `tsconfig.base.json`: t3's compiler
  options and its Effect language service rules, whose overrides for tests and
  test kits match paths from the repository's root, so they reach this
  package's.

```bash
pnpm --filter @consola/harness-core test        # vp test run
pnpm --filter @consola/harness-core typecheck   # effect-tsgo tsrs --noEmit
```

CI checks it in the per-package matrix (`.github/scripts/ci-scope.mjs`), and
`pnpm test` runs it. Three of its cases run on Linux only (since 42.52,
CON-220), as they failed on macOS in `shared`: one of `shell.test.ts`'s (a
login shell's `DEBUG` trap, which runs a copy of `printenv` that macOS kills)
and two of `Net.test.ts`'s (a wildcard host taking a port, which macOS allows
beside a LAN address). Since 42.52 (CON-220), Biome, Oxlint and CodeQL read it
like Consola's own code (`biome.jsonc`, `oxlint.config.mts`,
`.github/workflows/codeql.yml`); the rules t3's code has a backlog of warn in
the forks alone, each with its Linear issue beside it (`oxlint.config.mts`,
`FORKS`).
