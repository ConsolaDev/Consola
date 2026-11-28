# AGENTS.md

This file guides coding agents working in `packages/harness-core`
(`@consola/harness-core`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/harness-core`.

## What it is

What every harness builds on: the contract a harness implements (sessions,
turns, events, settings, and the optional MCP app methods: list tools, call a
tool, read a resource) and the code each one runs on. It is t3code's
`provider-core`, with the harness parts of t3's `contracts` and the helpers of
`shared` that a harness imports, forked out of the last copy of t3
(`vendor/t3code/UPSTREAM.md`, "Forked out of this folder") by 42.3 (Linear
CON-171) of project 42 ("The t3 fork"). Every harness package (`harness-*`,
from 42.6 on) imports it; the host registers them over it; the orchestration
(42.14) will turn their events into the thread's record.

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
    `makeBinaryPathSetting`, the `providerSettingsForm` annotations), each
    built-in harness's settings (`ClaudeSettings`, `CodexSettings`,
    `AntigravitySettings`) and `ProviderHostSettings` (below).
  - `@consola/harness-core/client` (`src/client.ts`): a harness's labels, icon
    and settings form (`defineProviderClient`, `makeProviderClientRegistry`),
    the only part of a harness a browser reads (`conversation-client`, 42.24).
  - `@consola/harness-core/modelShortName`: a model's short name.
- **The server side**, `src/server/`, Node code: the adapter contract
  (`ProviderAdapter.ts`, `ProviderAdapterV2`, with the MCP app methods), the
  driver contract (`driver.ts`, `adapterDriver.ts`), the host's port
  (`ProviderHost.ts`), ids (`IdAllocator.ts`), MCP sessions, snapshots and
  their probes, maintenance (finding and updating a CLI), text generation,
  usage, and the CLI helpers harnesses share (`HostProcess.ts`, `shell.ts`,
  `cliArgs.ts`, `semver.ts`, `oauthCallback.ts`, …). Each file is an entry
  point of its own: `@consola/harness-core/server/<file>`, as
  `@t3tools/provider-core/server/<file>` was.

### What a harness reads of the host's settings

`ProviderHost.settings` (and a usage scan's `settings`) hands a harness
`ProviderHostSettings`, never the server's whole `ServerSettings`: the
configured instances, whether it checks for updates, the four fields that set
its health refresh (`backgroundActivity`, its legacy profile and intervals),
and the model favorites and preferences the ACP registry discovers models by.
`contracts`' `ServerSettings` takes those seven fields from
`ProviderHostSettings.fields`, so the two cannot drift and the server's
settings satisfy the view. `DEFAULT_PROVIDER_HOST_SETTINGS` is its default, for
tests. A harness that needs another of the server's settings adds the field
here, taken by `ServerSettings` the same way.

## Where each file came from

Names, tags and schemas are t3's, unchanged but where listed here. t3's names
stay until 42.51 (CON-219).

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
  the three harnesses' settings, background activity, model favorites and
  preferences, branch naming, agent feedback, `ProviderHostSettings`,
  `ServerSettingsError`), `server.ts`, as `serverProvider.ts` beside
  `src/server/` (`ServerProvider` and its parts, a provider's runtime mode
  limit), `usage.ts` (a usage source and its token totals), `background.ts`
  (`BackgroundScope`), `git.ts` (`TextGenerationError`), `provider.ts`
  (`ProviderMcpSignInError`), `pullRequestReviewGuide.ts` (what text
  generation returns for a review guide), `resourceTelemetry.ts`
  (`ShellEnvironmentPatch`) and `settingsSecretValue.ts` (`SettingsSecretValue`,
  `settingsSecretLiteral`).
- **From `shared`, whole**, into `src/server/`: `HostProcess.ts`, `cliArgs.ts`,
  `semver.ts`, `oauthCallback.ts`, `shell.ts`, `t3McpToolPresentation.ts`,
  `backgroundActivitySettings.ts`, `appImageRuntimeEnv.ts`, `relaySigning.ts`,
  with the tests of five (`cliArgs`, `relaySigning`, `semver`, `shell`,
  `t3McpToolPresentation`). `shell.test.ts`'s case that decodes a desktop
  telemetry message, which is `contracts`', stayed in `shared` as
  `shellEnvironmentMessage.test.ts`.
- **From `shared`, the part `provider-core` reads**, into `src/server/` under
  the same names: `assistantCitations.ts` (`assistantCitationsToPlainText`,
  `parseAssistantCitationHref`), `composerContextReferences.ts` (the
  attachment-only prompt), `git.ts` (branch names), `htmlRender.ts`
  (`HtmlRenderReference`), `model.ts` (custom models' capabilities),
  `observability.ts` (`errorTag`, `causeErrorTag`, `routineSpan`),
  `orchestrationV2PendingBackgroundWork.ts`
  (`backgroundWorkHoldsCompletion`), `path.ts` (`foldLatinDiacritics`),
  `schemaJson.ts` (`extractJsonObject`). Private constants the two sides both
  read are in both, so neither exports a name t3 kept private: the citation
  format (`CITATION_PROTOCOL`, `CITATION_HREF_PREFIX`,
  `MAX_CITATION_HREF_LENGTH`, `CITATION_LINK`), `ROUTINE_ATTRIBUTE` and
  `model.ts`' `cloneDescriptor`.
- **`src/testing/`**: copies of `shared`'s test setup files, which t3's root
  test config ran for `provider-core` (`longTempDir.ts`, `providerEnv.ts`,
  `gitEnv.ts` with `gitRepositoryEnv.ts`) and of `symlinks.ts`, which a test
  reads. `shared` keeps its own, which other packages' tests use.
- **Changed:** every Effect key starts with `@consola/harness-core/` (t3's
  were `@t3tools/provider-core/…`, `@t3tools/shared/HostProcess/…`,
  `@t3tools/shared/shell/…` and `t3/provider/DeferringFailedCheck`); a key
  names a service in the Effect context and never travels. `ProviderHost`'s
  settings are `ProviderHostSettings` (above). `contracts`' `server.ts` became
  `serverProvider.ts`, so it does not sit beside `src/server/`.

What is left of `contracts` and `shared` after the port is 42.54's (CON-222);
`shared`'s other Node helpers go to `orchestration` (42.14, CON-182).

## How it is imported

Every harness and everything that reads a harness's shapes imports it: the
copied provider packages and lifted server under `vendor/t3code` (and
`contracts` and `shared` themselves, for what left them),
`client-runtime`, `@consola/host`, `@consola/harness-testing` (whose test
provider host is this package's `ProviderHost`) and `@consola/agent-ui`'s copy
of t3's chat. Each depends on it (`"@consola/harness-core": "workspace:*"`).

The browser reads the contract side, and a few pure files of the server side
too, but only through t3's copied views: `agent-ui`'s copy of t3's chat, and
`shared`'s files it reads, reach `server/assistantCitations.ts`,
`composerContextReferences.ts`, `git.ts`, `model.ts`, `path.ts`,
`relaySigning.ts` and `semver.ts` (none imports a builtin; its build would say
so). Nothing new may: `conversation-client` (42.24) reads only each harness's
`client` subpath, and a helper a browser needs moves to the contract side
first.

In project 42's order, `harness-testing` (42.6, CON-174,
`packages/harness-testing/AGENTS.md`) came first among the harness packages: it
imports this package and the wire alone, and its `TestProviderHost` holds
`ProviderHostSettings` (`DEFAULT_PROVIDER_HOST_SETTINGS` unless a test hands
others). Next are `harness-acp` (42.7, CON-175) and the other harnesses
(CON-176 to CON-181), whose tests run on it. A harness's `client` subpath imports this package's
contract side only, so a browser can read it. A harness that reaches into t3's
server (Claude's adapter reads `config.ts`, `serverSettings.ts`,
`processRunner.ts`, `mcpApps/McpAppSnapshot.ts`) turns that reach into a port
here that the host fills.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- no file, tests included, imports another workspace package than
  `@consola/conversation` (no `@consola/*`, no `@t3tools/*`), nothing outside
  `src/`, and no SDK; `package.json` has two dependencies, `effect` and
  `@consola/conversation`;
- the contract side imports only the modules of `effect` it uses
  (`CONTRACT_EFFECT_MODULES`: `Duration`, `Effect`, `Schema`,
  `SchemaTransformation`; some others do I/O themselves, and the test fails on a
  listed one the side no longer uses), `@consola/conversation` (and its entry
  points) and other contract-side files: never `src/server/`, never a Node
  builtin, and it refers to no global that reaches the machine
  (`MACHINE_GLOBALS`, the list `conversation`'s test keeps). The client entry
  point and the root reach nothing else;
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
Vite+ for tests and `effect-tsgo` for types, over the vendored
`tsconfig.base.json`. Two files keep what t3's root gave `provider-core`:

- `vite.config.ts`: t3's test settings (a node environment, 60 s timeouts, the
  timers it fakes, no retries) and its setup files, from `src/testing/`;
- `tsconfig.json` extends `tsconfig.effect.json`, a copy of t3's Effect
  language service rules: their overrides for tests and test kits match paths
  from the file that declares them, which `vendor/t3code`'s copy cannot reach
  from here.

```bash
pnpm --filter @consola/harness-core test        # vp test run
pnpm --filter @consola/harness-core typecheck   # effect-tsgo tsrs --noEmit
```

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it; a change to it
affects every vendored package that depends on it, so CI's `vendor` job runs
too. On macOS one of `shell.test.ts`'s cases fails (a login shell's `DEBUG`
trap), as it did in `shared`; CI runs on Linux. Biome, Oxlint and CodeQL skip
the package, as they skip `vendor/`, until 42.52 (CON-220) brings the forks
under them (`biome.jsonc`, `oxlint.config.mts`, `.github/workflows/codeql.yml`).
