# AGENTS.md

This file guides coding agents working in `packages/harness-antigravity`
(`@consola/harness-antigravity`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`. Paths
below are relative to `packages/harness-antigravity`.

## What it is

Antigravity's harness: Google's `agy` CLI, driven over the Agent Client Protocol
(`agy acp`) on the shared ACP adapter, `@consola/harness-acp`. In t3, Antigravity
lived inside its server; its files were lifted out of it with Claude's and
Codex's, and moved here from the last copy of t3 (at t3's `c1bc3845`).

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

**`@consola/host` registers it.** The host's harness list
(`packages/host/src/runtime/drivers.ts`) includes `AntigravityDriver`, and the
machine host runs it on the desktop in CLI-profile mode (`useCliProfile: true`):
it resolves the person's own installed `agy` CLI (`skipManaged: true`,
`allowAnyOverrideName: true`), uses their existing profile (`homePath` or
`GEMINI_HOME` or `~/.gemini`) with `--app-data-dir antigravity-cli`, preserves
ambient auth environment variables without overwriting `settings.json` or
spoofing `SSH_CONNECTION`, skips eager `authenticate` so `agy acp` uses its
native silent sign-in (failing with CLI sign-in instructions when signed out),
forwards `launchArgs`, and runs a one-shot background `refreshModels()` on
startup so models and modes populate before the first turn. The session host's
CLI does not offer Antigravity to cloud sandboxes. Its `./testing` entry
(`src/testing.ts`, for tests only: the fixtures and the harness
`AntigravityProvider.test.ts` runs, in `server/AntigravityProvider.testkit.ts`,
and `buildAntigravityModelsFromSession`) is what the orchestration's registry
tests run Antigravity's provider on
(`packages/orchestration/src/provider/ProviderRegistry.antigravity.test.ts`:
the cases of t3's test that merge its snapshots through `mergeProviderSnapshot`,
which this package's own tests leave out).

## Two sides

- **The client side**: `src/client.ts` (`./client`, `antigravityClient`: its
  label, model family and settings form for t3's provider registry) and
  `src/settings.ts` (`./settings`: `AntigravitySettings`, `AntigravityAuthMethod`,
  `ANTIGRAVITY_AUTH_METHODS`). A browser reads them (`conversation-client`'s
  registry, its `providerClients.ts`), so they import only the wire,
  harness-core's contract side and `effect/Effect` and `effect/Schema`, and do
  no I/O.
- **The server side**: `src/server.ts` (`./server`) and `src/server/`, Node code.
  `./server` exports what a host registers Antigravity with: `AntigravityDriver`
  (with `AntigravityDriverEnv`), `readAntigravityFolderFiles` and
  `ANTIGRAVITY_FOLDER_FILES` (workspace hooks, plugins, rules, skills and
  instruction files `agy acp` loads, for the machine host's folder-trust
  prompt), and three modules as namespaces, `AntigravityAdapterV2`,
  `AntigravityInstallation` and `AntigravityUsage`. A host that registers it
  provides, beside `ProviderHost` and the services the driver's env names,
  `AntigravityInstallation.AntigravityInstallation.layerLazy` (or `.layer`; the
  lazy layer touches nothing in the managed directory until an Antigravity
  instance asks for it) and `AntigravityUsage.layer` where usage is scanned.

The server side's files, each under t3's name:

- the run: `AntigravityAdapterV2` (the adapter, a flavour of harness-acp's
  `makeAcpAdapterV2`), `AntigravityDriver` (the driver: instances, spawn,
  snapshot, sign-in, usage, text generation);
- Antigravity's ACP: `AntigravityAcpSupport` (the runtime over harness-acp's
  session runtime, model and mode selection, prompts with attachments, which
  of t3's MCP tools it approves), `AntigravityProtocol` (its updates and
  extensions read as harness-core's events), `AntigravityChildWork` (subagents
  read from its own files), `AntigravityTurnOutcome` (a turn's end, read from
  its session log), `AntigravityClientFiles`, `AntigravityEditLocation`,
  `AntigravitySessionFiles`, `AntigravityProfilePaths`;
- sign-in: `AntigravityAuth`, `antigravityAuthSupport` (the instance's profile
  folders, its CLI's own sign-in), `antigravityCallback`;
- the managed runtime: `AntigravityInstallation` (download, verify, lease and
  remove Google's `agy` release), `antigravityCliRelease` (its manifests);
- the status probe, `AntigravityProvider`; skills, `AntigravitySkills`; usage,
  `AntigravityUsage` and `antigravityUsageReader` (Antigravity's own SQLite
  files, read with `node:sqlite`); text generation,
  `AntigravityTextGeneration`.

Antigravity's usage reader needs no `@napi-rs/keyring`: t3 dropped the
keyring-based reader (`antigravityUsageLimits.ts`) before the last copy, and the
host's bundle still holds no keyring (`packages/host/src/session/bundle.test.ts` fails on
any package it requires that it does not name).

## Where each file came from

The twenty files moved whole (`git mv`, their history follows) from the lifted
server, t3's `apps/server/src` (`orchestration-v2/Adapters/`, `provider/`,
`provider/Drivers/`, `provider/acp/` and `textGeneration/`), into
`src/server/`, with these changes:

- **No server file.** What they reached in t3's server is now harness-core's,
  or went:
  - `ProviderSendTurnInput` (`contracts`): `buildAntigravityPrompt` takes the
    input text and a list of the wire's `ChatAttachment`, as harness-acp's
    `buildAttachmentPrompt` hands them.
  - The server's `package.json` version, sent as the ACP client's version: a
    constant, `CONSOLA_CLIENT_VERSION` (`0.1.13`, t3's at the last copy), with
    t3's client name.
  - `mcp/McpToolExposure.ts`'s two tool names: `TOOL_SEARCH` and `TOOL_CALL`,
    now `@consola/harness-core/server/mcpSession`'s.
  - `providerCompatibility.ts`'s `brokenRuntimeError`: now
    `@consola/harness-core/server/compatibility`'s, beside `brokenVersionDetail`
    (Codex's adapter and the orchestration's registry read it too).
  - `Errors.ts`' `ProviderDriverError` and `ProviderAuthService.ts`'
    `ProviderAuthController`: re-exports of harness-core's, read from
    `server/errors` and `server/auth`.
  - `AntigravityInstallation`'s `ServerConfig`, `ServerSettingsService` and
    `ModelManifest`: `ProviderHost`'s `paths.baseDir`, `settings.get` and
    `compatibility`, which the server's `ProviderHostLive` builds from the same
    three, so the server rates a version as before.
- **Settings.** `AntigravitySettings` and its auth methods left harness-core's
  `settings.ts` for `src/settings.ts`, and the lifted server's
  `policy/managedProviders.ts` and `settingsSecrets.ts` read them from
  `./settings`.
- **Client.** `src/client.ts` is new: t3 kept Antigravity's entry inline in
  `client-runtime`'s `providerClients.ts`, which listed `antigravityClient`
  instead, as `@consola/conversation-client`'s `providerClients.ts` does now
  (no icon: t3's views drew Antigravity's from their own set).
- **Keys.** The two Effect keys are `@consola/harness-antigravity/server/AntigravityInstallation`
  and `@consola/harness-antigravity/server/AntigravityUsage` (t3's
  `t3/provider/AntigravityInstallation` and `t3/provider/Drivers/AntigravityUsage`).

Its names are Consola's: identifiers, log labels, messages, temporary folders'
prefixes and the client name sent to `agy` (`consola`, "Consola"; its version,
`CONSOLA_CLIENT_VERSION`, stays t3's `0.1.13`). What keeps t3's name keeps it
for a reason (root `AGENTS.md`, "The packages forked out of t3code"): above all
the MCP server t3's adapters give an agent (`t3-code`) and its tools
(`t3_thread_send`, …), which models are taught and records hold. So does
`.t3-rule-copies.json`, the list of rules it copied into a profile folder,
which an instance's earlier copies are found by, and `t3-runtime-modes.json`
beside it, the runtime modes `agy` last offered, which the next start reads.

### The tests

No lift copied t3's Antigravity tests. The eighteen test files and the
child-work test kit come from t3 at `c1bc3845`, beside the files they test, with
the mock ACP agent they run (`scripts/acp-mock-agent.ts` and
`acpMockCancellationState.ts`, now in `src/testing/`), pointed at the forks'
names. What they reached in t3's server is replaced:

- the host t3 built from its config, settings, background policy, secret store
  and `ProviderHostLive` is `@consola/harness-testing`'s `TestProviderHost`;
- t3's bundled model manifest's Antigravity entry (its compatibility policy for
  t3 0.1.13, rated as the server rates a version, and its model catalog) is
  `src/testing/bundledManifest.ts`;
- `src/server/AcpAdapterV2.testkit.ts` holds t3's ACP test kit's `makeTurnInput`
  alone;
- an attachment's file is the attachments folder joined with its id, as
  `TestProviderHost` resolves it.

Left out, as they test t3's server rather than Antigravity: the pricing half of
one usage-reader case (the server's `usage/usagePricing.ts`), and two provider
cases and the restart half of a third, which merge snapshots through the
server's `ProviderRegistry` (`mergeProviderSnapshot`, the orchestration's).

`src/testing/` also holds the setup files t3's root test config ran (copies of
`longTempDir.ts` and `providerEnv.ts`, and `gitEnv.ts`, which unsets an
inherited `GIT_DIR` with `@consola/harness-testing/gitRepositoryEnv`), as
harness-acp's does.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- among workspace packages, no file imports anything but
  `@consola/harness-acp`, `@consola/acp-protocol`, `@consola/harness-core` and
  `@consola/conversation`, each by its name or an entry point, never a path
  inside it: no `@t3tools/*`, no file of the lifted server (`t3/…`), no other
  harness; nothing outside `src/`; no SDK;
- the client side (`client.ts`, `settings.ts`, and what they load) imports only
  the wire, harness-core's contract side (its root, `client`, `modelShortName`
  and `shared/`), `effect/Effect`, `effect/Schema` and each other, and refers to
  no global that reaches the machine;
- the server side may also import harness-acp's and acp-protocol's entry points,
  any module of `effect`, Node's builtins by their `node:` names, `diff`,
  `proper-lockfile` and `yaml`, and never test code; `server.ts` only re-exports
  `src/server/` files;
- every Effect key it declares starts with `@consola/harness-antigravity/`, and
  it declares the two above;
- `package.json` is private and MIT (with t3's `LICENSE` beside it), depends on
  those four workspace packages, `effect` and the three libraries alone, and
  exports `./client`, `./settings` and `./server`, source files that exist, with
  no root.

Tests, test kits (`*.testkit.ts`) and `src/testing/` may also import the
package's `devDependencies` and, of the workspace's test kits,
`@consola/harness-testing`, a devDependency (CI's `lint` job fails a package
that lists it anywhere else).

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` (a root devDependency) for types, as
harness-acp does: `vite.config.ts` keeps t3's test settings and setup files, and
`tsconfig.json` (with t3's server `lib`) extends the root's
`tsconfig.base.json`, t3's compiler options and Effect language service rules,
whose overrides reach this package's tests and test kits.

```bash
pnpm --filter @consola/harness-antigravity test        # vp test run
pnpm --filter @consola/harness-antigravity typecheck   # effect-tsgo tsrs --noEmit
```

CI checks it in the per-package matrix (`.github/scripts/ci-scope.mjs`, on
Linux), and `pnpm test` runs it; a change to it checks the orchestration too,
whose registry tests run it on its `testing` kit.

`AntigravityInstallation.test.ts`'s "explains that the linux-arm64 runtime needs 4
KiB pages…" found a fault in t3's code beneath this package, fixed here: the mock
runtime aborts before it reads `initialize`, so the write of `initialize` failed, and
`acp-protocol` ended the connection with that failed write rather than the process's
exit; then the end closed the session runtime's scope, and the pending `initialize`
could be resumed as interrupted before the error reached it, which the install reads
as cancelled, with no stderr to find the page size in. A person on such a kernel saw
"Installation cancelled" for a crashing `agy`. `acp-protocol` now names a failed
write by the agent's exit when it comes within the stream end's grace, and
`harness-acp` fails a call the end interrupted with the end it recorded (each
package's guide says how, with the tests that reproduce it).

Biome, Oxlint and CodeQL read it like Consola's own code (`biome.jsonc`,
`oxlint.config.mts`, `.github/workflows/codeql.yml`); the rules t3's code has a
backlog of warn in the forks alone (`oxlint.config.mts`, `FORKS`).
