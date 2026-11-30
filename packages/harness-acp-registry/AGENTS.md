# AGENTS.md

This file guides coding agents working in `packages/harness-acp-registry`
(`@consola/harness-acp-registry`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`. Paths
below are relative to `packages/harness-acp-registry`.

## What it is

The ACP registry's harness: any agent the Agent Client Protocol's registry lists
(Claude ACP, Copilot, Devin, Droid, Kimi, OpenCode and others), or a local ACP
command, run on the shared ACP adapter (`@consola/harness-acp`) over
`@consola/harness-core`. It reads the registry's catalog
(`cdn.agentclientprotocol.com`), installs an agent's distribution (a binary
archive, `npx` or `uvx`) under its cache, starts it and speaks the protocol to
it; it has no SDK.

It is t3code's `provider-acp-registry`, forked out of the last copy of t3
(`vendor/t3code/UPSTREAM.md`, "Forked out of this folder") by 42.8 (Linear
CON-176) of project 42 ("The t3 fork"), with the other three harnesses built on
the shared ACP adapter (`@consola/harness-acp`) in the same change:
`@consola/harness-grok`, `@consola/harness-kiro` and `@consola/harness-fx`.
`@consola/host` registers it (`src/runtime/drivers.ts`, behind the
CLI-credentials guard), with its catalog's layer
(`AcpRegistrySupport.layerFromHost`, `src/runtime/orchestration.ts`), and so
does the lifted server (`provider/builtInDrivers.ts`, with its terminals and
hydration); `@consola/conversation-client` reads its client side (its
`providerClients.ts`).

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

## What it holds

Each entry point is a file of its own (`@consola/harness-acp-registry/<entry>`);
the package has no root.

- **The client side**, which a browser reads: `client` (`acpRegistryClient`: the
  registry's label, icon and settings form, with no default instance) and
  `settings` (`AcpRegistrySettings`, the instance's settings schema the form is
  drawn from). They do no I/O (below).
- **The server side**, Node code:
  - `server`: `AcpRegistryDriver` (the driver the host registers: the agent's
    status, models and commands from a probe session, sign-in, text generation),
    `AcpRegistryAdapterV2Driver`, the run adapter (`server/adapter.ts`,
    harness-acp's `makeAcpAdapterV2` with each agent's own quirks:
    `claudeAcp.ts`, `copilotAcp.ts`, `devinAcp.ts`, `droidAcp.ts`, `kimiAcp.ts`,
    `ompAcp.ts`, `opencodeAcp.ts`), and `acpRegistryManagedBinaryDirectories`,
    the folders its installs live in.
  - `server/AcpRegistrySupport`: the registry's catalog and installs
    (`AcpRegistryCatalog`, an Effect service), which the host and the lifted
    server read.
  - `server/AcpRegistryRuntimeCoordinator`: what an instance's sessions and
    probes share (`AcpRegistryRuntimeCoordinator`, an Effect service): a
    foreground start goes before a background probe of the same agent, and the
    commands, live configuration and URL sign-in actions each instance
    publishes.
  - `testing`: internals t3's own replay tests and fixture recorder drive
    directly (no file in Consola imports it).

**It reads no login.** An agent signs itself in; the env-var auth methods read
secret-backed settings fields, which the host's secret store never holds, and
what it keeps of a sign-in is whether the last probe was signed in, in its own
cache (`server/authenticationState.ts`). `@consola/host`'s `AGENTS.md` ("The
host never reads a CLI's login") lists it so.

## Where each file came from

Every file of `provider-acp-registry`, moved whole (`git mv`, its history
follows) but `tsconfig.json`, which the package's own replaced (below), with
these changes:

- Its two Effect keys are
  `@consola/harness-acp-registry/server/AcpRegistrySupport/AcpRegistryCatalog`
  and `@consola/harness-acp-registry/server/AcpRegistryRuntimeCoordinator` (t3's
  started `@t3tools/provider-acp-registry/`).
- `server/learnedModelOptions.ts` took `contracts`' `ServerSettings` for the
  model favorites and preferences it orders discovered models by; it takes
  harness-core's `ProviderHostSettings`, the part of the server's settings a
  harness reads, which holds both. `server/driver.test.ts` and
  `server/AcpRegistrySupport.test.ts` took `DEFAULT_SERVER_SETTINGS`; they take
  `DEFAULT_PROVIDER_HOST_SETTINGS`.
- `package.json` is the package's own: `@consola/acp-protocol` is a dependency
  (the copy listed it among the devDependencies, though the source imports it),
  and `@t3tools/contracts` and `@t3tools/shared` are gone (no source file
  imports either now); `@noble/hashes` stays, for the installs' SHA-256.
- **New:** `src/testing/`, the setup files t3's root test config ran for the
  package (`longTempDir.ts` and `providerEnv.ts`, copies as harness-core's, and
  `gitEnv.ts`, over `@consola/harness-testing/gitRepositoryEnv`);
  `vite.config.ts`, `tsconfig.json` and `tsconfig.effect.json` (below);
  `src/boundary.test.ts` (below).

42.51 (CON-219) gave t3's names in it Consola's: identifiers, environment
variables, log labels, messages, temporary folders' prefixes and the client
names it gives an agent (`consola-provider-auth`, `consola-provider-test`,
`consola-session-manager`). What keeps t3's name keeps it for a reason (root
`AGENTS.md`, "Vendored t3code"): above all the MCP server t3's adapters give an
agent (`t3-code`) and its tools (`t3_thread_send`, …), which models are taught
and records hold.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- no file, tests included, imports another workspace package than
  `@consola/harness-core`, `@consola/conversation`, `@consola/acp-protocol` and
  `@consola/harness-acp`, each by its name or an entry point, never a path
  inside it: no `@t3tools/*` package, no lifted server (`t3`), no other harness,
  nothing from `vendor/t3code`, nothing outside `src/`;
- **the client side** (`client.ts`, `settings.ts`) imports only
  `@consola/conversation`, harness-core's contract side (its root, `client`,
  `modelShortName` and `shared/` entries, never `server/`), the modules of
  `effect` it lists (`CLIENT_EFFECT_MODULES`) and each other, and refers to no
  global that reaches the machine: it loads in a browser, as
  `conversation-client` (42.24) will read it; nothing of the ACP adapter or the
  protocol;
- **the server side** (every other source file) imports only those four,
  `effect`, `@noble/hashes` (an install's SHA-256), Node's builtins by their
  `node:` names and its own source files, never test code: it speaks ACP to its
  CLI and has no SDK;
- every Effect key it declares starts with `@consola/harness-acp-registry/`;
- `package.json` is private and MIT, depends on those four packages and `effect`
  and `@noble/hashes` alone, and exports only source files that exist, each
  under its own name, with no root.

Tests, their kits and fake agents (`*.testkit.ts`, `*.fixture.ts`, a `testing/`
or `testFixtures/` folder) and `src/testing/` may also import
`@consola/harness-testing` and the package's `devDependencies`.
`@consola/harness-testing` is for tests only, so it is a devDependency
(`.github/scripts/check-test-only-packages.mjs`, in CI's `lint` job). A browser
bundle never takes the server side: `@consola/conversation-client` reads only
the `client` entry point (its `providerClients.ts`), and every browser build Consola makes refuses every entry of a
harness package but `client` and `settings`, and any file under its
`src/server…` or `src/testing…` however it was reached, naming the file
(`browserBundleGuard`, `tools/closed-source-sdks.mjs`). It does not refuse a
path to another file, so the Node side stays under those two folders.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` for types, over the vendored
`tsconfig.base.json`, as harness-acp does:

- `vite.config.ts`: t3's test settings (a node environment, 60 s timeouts, the
  timers it fakes, no retries) and its setup files, from `src/testing/`. Its
  tests ran under `vendor/t3code`'s root config (`--config
  ../../vite.config.ts`) before the fork;
- `tsconfig.json` extends `tsconfig.effect.json`, a copy of t3's Effect language
  service rules, whose overrides for tests and test kits match paths from the
  file that declares them.

```bash
pnpm --filter @consola/harness-acp-registry test        # vp test run
pnpm --filter @consola/harness-acp-registry typecheck   # effect-tsgo tsrs --noEmit
```

Its tests need no agent: they run fake agents and fake installers
(`server/testing/*.fixture.sh`, `@consola/harness-testing`'s fake CLIs).

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it. No vendored package
imports it any more (`client-runtime` did, until 42.55, CON-223). Since 42.52
(CON-220), Biome, Oxlint and CodeQL read it like Consola's own code
(`biome.jsonc`, `oxlint.config.mts`, `.github/workflows/codeql.yml`); the rules
t3's code has a backlog of warn in the forks alone, each with its Linear issue
beside it (`oxlint.config.mts`, `FORKS`).
