# AGENTS.md

This file guides coding agents working in `packages/harness-codex`
(`@consola/harness-codex`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/harness-codex`.

## What it is

The Codex harness: Codex's driver, which a host registers, and its adapter,
which drives `codex app-server` over `@consola/codex-protocol`, with everything
around them that only Codex uses (its home layout and managed home, its ChatGPT
sign-in and the token listener a managed Codex reads its tokens from, its
installation service, its launch arguments, model catalog, usage and usage
limits, its thread revert, tool presentation and token usage, and its text
generation). It is the Codex part of t3code's server, which Track 0 lifted into
the copy of t3 (its `apps/server`) and re-exported from
`@t3tools/provider-codex`, forked out of the last copy of t3 (at t3's
`c1bc3845`) by 42.12 (Linear CON-180) of project 42 ("The t3 fork"). It is a
package for the first time: in t3, Codex lives inside its server.

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

## Its entries

- `./server` (`src/server.ts`): `CodexDriver` and `CodexDriverEnv`, the
  adapter's module as `CodexAdapterV2` (as t3's server imports it) and its
  `createCodexAdapterV2`, `CODEX_DRIVER_KIND`, `CodexProviderCapabilitiesV2`
  and `normalizeCodexThreadLoadModelSelection`; the services a Codex session
  composes (`CodexInstallation`, whose `layer` probes the `codex` on the
  `PATH` as it is built and whose `layerLazy` builds it on its first use,
  and `CodexManagedTokenBroker`); and the helpers
  t3's server reads beside them (`resolveCodexHomeLayout`,
  `classifyCodexManagedError`, `codexPlanLabel`, `codexRateLimitsToLimits`),
  what the machine host reads for the folder-trust rule (CON-234): Codex's own
  record of a trusted folder (`readCodexFolderTrust`, `codexTrustedFolders`,
  `server/CodexFolderTrust.ts`: `[projects."<folder>"] trust_level = "trusted"`
  in `<CODEX_HOME>/config.toml`, for the folder's real path or its repository's,
  "untrusted" for anything else) and the CLI's version (`probeCodexCliVersion`), and
  what the host hands the orchestration of Codex's failures, which t3's turn
  start named itself (`codexOutcomeUnknown`, `codexFailureCode`,
  `server/turnFailures.ts`).
  MCP elicitations (`CodexMcpElicitation.ts`) are Codex's card over
  harness-core's answer (`@consola/harness-core/shared/mcpElicitation`).
- `./settings`: `CodexSettings`, which stays in harness-core with the other
  harnesses' settings, since `ServerSettings` names it.
- `./client` (`src/client.ts`): `codexClient`, Codex's provider client entry
  (its label, the model families its short names drop, the ACP registry agent
  it stands for, its settings form), which `@consola/conversation-client`'s
  `providerClients.ts` lists (`client-runtime`'s did, until 42.55). A browser
  reads it, so it imports harness-core's contract side and the
  wire alone. t3 kept it as an unnamed entry of that registry, with no icon (the
  web app draws Codex's own).
- `./testing` (`src/testing.ts`): the replay test kit, for tests only. Codex's
  adapter over an app-server that replays a recorded transcript
  (`replayAdapter`, `makeReplayDriver`, `decodeCodexReplayTranscript`), the
  provider host it runs on (`makeReplayProviderHost`, harness-testing's test
  host with a store for MCP apps and the replay's image embeds), and the
  transcripts the adapter's tests build (`CodexReplayTranscripts.testkit.ts`: a
  session's preamble and turns, the config reads Codex asks before a turn, the
  background command fixtures). The orchestration's replays of Codex (in t3's
  server tree, `orchestration-v2/testkit/CodexOrchestratorReplayHarness.ts`,
  `CodexReplayFixtures.integration.test.ts`, `CodexReplayRuns.integration.test.ts`)
  are built on it, so the harness names no orchestration.

Source files live flat in `src/server/` (t3's `provider/`, `provider/Drivers/`,
`orchestration-v2/Adapters/`, `textGeneration/` and `usage/` files, under their
own names), tests beside them; `src/testing/` holds the setup files the tests
run with (below).

## What it reaches of the host

Where Codex reached into t3's server, it now reads harness-core's ports, which
the host fills (t3's `ProviderHostLive` does for the lifted server and the
Consola host):

- `ProviderHost` (`@consola/harness-core/server/ProviderHost`): where a
  thread's attachments are (`resolveAttachmentPath`, the folders in `paths`),
  the extracted text beside one (`resolveExtractedTextPath`), the agent count
  and command stops port discovery reads (`trackAgent`,
  `watchAgentCommandStops`, and the thread variable `AGENT_THREAD_ENV`), the
  host's store for MCP apps (`snapshotMcpApp` saves a tool's `ui://`
  document, `discardMcpApp` removes one the row will not show), the image embeds a reply gains for
  the images Codex saved (`appendGeneratedImageEmbeds`, which reads the chat's
  Markdown pipeline, so the host answers it), the web app's URL a managed
  sign-in returns to (`webAppUrl`), its compatibility policy (`compatibility`,
  read by the installation service) and its settings (read by the ChatGPT
  sign-in to count the environment's accounts). Each optional member that is
  absent turns off only what it serves: no MCP app capture, no image embeds,
  no default return page.
- `ServerSecretStore` and `ProviderCredentialStore`
  (`@consola/harness-core/server/…`): where the ChatGPT sign-in keeps its
  sessions. The Consola host's store keeps nothing (`packages/host/AGENTS.md`,
  "Stand-ins"), and the host never hydrates a managed Codex.
- `ServerEnvironmentIdentity` (`@consola/harness-core/server/ServerEnvironment`):
  the environment the sign-in and the token listener name.
- `ProviderAnalytics` (`@consola/harness-core/server/ProviderAnalytics`),
  read optionally: the sign-in's product events. No Consola host fills it.

## A thread in a worktree

Codex resolves a linked worktree's trust through its main repository: where
the person trusts the repository in Codex, a worktree made from any branch
would load that branch's `.codex` config layer (its developer instructions, MCP
servers, hooks), seen with codex-cli 0.172.0 (`codex debug prompt-input` in
such a worktree shows the branch's instructions). So a thread whose folder is
in a linked worktree (git's folder is not its common folder: a conversation's
own worktree, `packages/host/AGENTS.md`, or a session opened in a worktree), or
whose runtime policy names a `projectRoot` other than its `cwd`, starts and
resumes with its folder, the worktree, its main repository (the parent of git's
common folder, which Codex resolves the worktree's trust through) and the
project's root untrusted in its own config (`codexWorktreeProjectTrust`:
`projects`, each as given and by its real path), which Codex merges into its
project trust for that thread alone: it loads no project config layer there,
which is less than the main checkout would, never more. It only ever says
`untrusted`, and a thread in the main checkout, or in a folder git does not
know, gets none. A `-c` override would not do
it: one app-server serves every thread of an instance, and a dotted key splits
a path on its dots. Checked through `codex app-server` with a stand-in model
provider recording the request (the branch's instructions there without it,
absent with it, a worktree under a dotted folder included), and with
`codex debug prompt-input` under the same overrides as `-c projects={…}`
(a worktree reached through a symlinked path, alone and with its root; the
main checkout through the same link still loading its own layer); recheck on a
Codex upgrade. The branch's skills still load, as an untrusted folder's do.

## MCP apps

The adapter keeps t3's capture (Codex's `mcpAppUi`): when a tool's call names
a `ui://` resource, it reads the document through app-server
(`mcpServer/resource/read`) and hands the answer to the host's store
(`ProviderHost.snapshotMcpApp`), which saves it with the content security policy
the tool asked for and answers the reference the tool row carries. Saving is
the orchestration's (`mcpApps/McpAppSnapshot.ts` in t3's server, 42.14), the
harness only reads.

## Stopping one command

`stopCommand` ends one command its turn left running
(`thread/backgroundTerminals/terminate` for that command's terminal), by its
item's id, and its end wakes nobody. One whose terminal or thread is already gone
gets no report from Codex, so the adapter ends it itself, as a turn's Stop does.
One that is not running any more needs no stop. A command whose turn still runs
is refused, as is one Codex gave no terminal for. Which command a server is part
of (`traceAgentCommands`) is read from `CODEX_TOOL_CALL_ID` in its environment.

What a command prints in its first moments may never reach us: Codex starts the
process, waits up to 150 ms for it to exit, and only then listens for output to
send (`start_streaming_output`, in its `unified_exec`, at `rust-v0.159.0`). The
adapter passes on every `outputDelta` it gets. The `command_output_streaming`
recording shows the loss: its command prints four lines, and the first is in no
`outputDelta` and not in the final output either.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- no file, tests included, imports another workspace package than
  `@consola/harness-core`, `@consola/conversation` and `@consola/codex-protocol`
  (and, in test code, `@consola/harness-testing`), each by its name or an entry
  point, never a path inside it; nothing of t3's server (`t3/…`), nothing
  outside `src/`, no SDK, no other harness;
- a source file imports only those, `effect`, `proper-lockfile` (the ChatGPT
  sign-in's lease), Node's builtins by their `node:` names and its own source
  files, never test code;
- the client side, `client.ts` and `settings.ts` (both reach a browser),
  imports harness-core's contract side (its root, `client`, `modelShortName`,
  `shared/…`), the wire, the modules of `effect` listed in
  `CLIENT_EFFECT_MODULES` (none today; never one that does I/O, such as
  `effect/http` or `effect/process`) and the other client-side file alone, and
  uses no global that reaches the machine (`MACHINE_GLOBALS`), as every
  harness's client side;
- test code is the tests, `src/testing/`, the test kits (`*.testkit.ts`) and
  `testing.ts`; it may import the package's `devDependencies`;
- every Effect key it declares starts with `@consola/harness-codex/`;
- `package.json` is private and MIT, depends on those five packages alone, and
  exports `./client`, `./server`, `./settings` and `./testing`.

The host's boundary test lists the package among the harnesses it registers
(`HARNESSES`): the rings that run t3's runtime may name its entries, never
`core`, and its `testing` entry stays a test kit. Every browser build Consola
makes lets in a harness's `client` and `settings` entries alone
(`HARNESS_CLIENT_ENTRIES`), and refuses any file under its `src/server…` or
`src/testing…` however it was reached (`browserBundleGuard`,
`tools/closed-source-sdks.mjs`), so a browser reads `./client` and
`./settings`, never `./server` or `./testing`. It does not refuse a path to
another file, so the Node side stays under those two folders.

## Where each file came from

Every file moved whole (`git mv`, its history follows), with these changes:

- Every Effect key starts with `@consola/harness-codex/` (t3's were
  `t3/provider/CodexInstallation`, `t3/provider/CodexManagedTokenBroker`,
  `t3/usage/CodexUsageHistory`,
  `t3/orchestration-v2/Adapters/CodexAdapterV2/CodexAppServerClientFactory`).
- What reached t3's server reads harness-core's ports ("What it reaches of
  the host"): the adapter takes a `host` (`CodexAdapterHost`, the
  `ProviderHost` members a turn reads) where it took the server's config, and
  `createCodexAdapterV2` and the app-server client factory read `ProviderHost`
  where they read `ServerConfig` and `PortScanner.PortDiscovery`; the
  installation service takes its folder and compatibility from `ProviderHost`
  where it took `ServerConfig` and the model manifest; text generation, the
  managed runtime and the sign-in likewise.
- The installation service can be built on its first use
  (`CodexInstallation.layerLazy`, `makeLazyCodexInstallation`; 42.19's review,
  CON-236): t3's is built as its layer is, and building it probes the `codex`
  on the `PATH` (`reuseLocal`). The lazy one answers its managed folder and
  its compatibility (the host's policy, which an unmanaged Codex alone reads)
  without building it, and builds it once for the rest, in a fiber of its
  layer's scope: a caller that is interrupted only stops waiting, so no build
  is left half done (an install it started still running) for a second one.
- The client version Codex is told at `initialize` is a constant,
  `CODEX_CLIENT_VERSION` (`0.1.13`, t3's server version at the last copy,
  which it read from the server's `package.json`).
- From `shared`, Codex's alone: `codexAuthHandoff.ts`, `providerAuthReturnUrl.ts`
  (with their tests). `codexAuthCallback.ts` (the desktop's loopback helper,
  which nothing in Consola imported) and three test fixtures no test read
  (`codexCollabMockPeer.mjs`, `.sh`, `codexMultiAgentWire.json`) were deleted.
  `generatedImageMarkdown.ts` stayed in `shared`: it reads the chat's Markdown
  pipeline (`markdownPipeline.ts`, `markdownLinks.ts`), which no harness carries,
  so the adapter asks the host (`ProviderHost.appendGeneratedImageEmbeds`).
- To harness-core, which Claude's harness reads too (one copy, the same as
  42.11 takes): the answer to an MCP elicitation (`shared/mcpElicitation.ts`,
  out of `CodexMcpElicitation.ts`, whose Codex part, the approval card's
  options, stays here and imports it), the text delta coalescer, the reset
  credit coordinator, the broken runtime refusal and the event logging rules
  (`server/providerEventLogging.ts`).
- **New:** `src/client.ts`, `src/testing.ts`,
  `src/server/CodexReplayTranscripts.testkit.ts` (the transcript builders,
  hoisted from the adapter's tests), and in the test kit the replay provider
  host and `replayAdapter`, in place of the orchestration's registry layer;
  `src/testing/` (copies of the setup files t3's root test config ran:
  `longTempDir.ts`, `providerEnv.ts`, `gitEnv.ts` over harness-testing's
  `gitRepositoryEnv`); `vite.config.ts` and `tsconfig.json` (below);
  `src/boundary.test.ts`.

Left with the orchestration, t3's server tree: the Codex replay fixtures
(each scenario's `codex_transcript.ndjson` and `codex_output.ts`, beside the
other drivers', with `fixtures/index.ts`), which run Codex's adapter through
the orchestrator; the four adapter cases that run the orchestrator too
(`CodexReplayRuns.integration.test.ts`); the text generation routing cases
(`textGeneration/TextGeneration.test.ts`), which test t3's text generation
service; the manifest's fallback to its bundled Codex policy
(`provider/ModelManifest.test.ts`), which the server's `ProviderHostLive`
answers `ProviderHost.compatibility` from; and the Codex usage migration. 42.14 (CON-182) took them with the
orchestration (`packages/orchestration/src/`, at the same paths).

42.51 (CON-219) gave t3's names in it Consola's: identifiers, messages,
temporary folders' prefixes (`consola-…`) and Codex's client name (`Consola`, at
t3's version, `CODEX_CLIENT_VERSION`), which the orchestration's Codex
recordings now hold too. What keeps t3's name keeps it for a reason (root
`AGENTS.md`, "The packages forked out of t3code"): above all the MCP server
t3's adapters give an agent (`t3-code`) and its tools (`t3_thread_send`, …),
which models are taught and records hold. Its originator (`CODEX_ORIGINATOR`)
stays t3's, "T3 Code": Codex's backend tailors the model catalog to the
originator, and no catalog read under "Consola" has been checked yet.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` (a root devDependency) for types, as
harness-core does:

- `vite.config.ts`: t3's test settings (a node environment, 60 s timeouts, the
  timers it fakes, no retries), its setup files from `src/testing/`, and the
  one case not run here (`NOT_RUN_HERE`: it starts t3's CLI entry, which is not
  in Consola), as the lifted server's config skipped it;
- `tsconfig.json` extends the root's `tsconfig.base.json` (t3's compiler
  options and Effect language service rules, whose overrides reach this
  package's tests and test kits), with t3's server `lib`.

```bash
pnpm --filter @consola/harness-codex test        # vp test run
pnpm --filter @consola/harness-codex typecheck   # effect-tsgo tsrs --noEmit
```

CI checks it in the per-package matrix (`.github/scripts/ci-scope.mjs`), and
`pnpm test` runs it; a change to it checks the orchestration too, whose Codex
replays run on its `testing` kit. Since 42.52 (CON-220), Biome, Oxlint and
CodeQL read it like Consola's own code (`biome.jsonc`, `oxlint.config.mts`,
`.github/workflows/codeql.yml`); the rules t3's code has a backlog of warn in
the forks alone, each with its Linear issue beside it (`oxlint.config.mts`,
`FORKS`).
