# AGENTS.md

This file guides coding agents working in `packages/harness-cursor`
(`@consola/harness-cursor`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/harness-cursor`.

## What it is

Cursor as a harness: its driver and run adapter over the Cursor SDK
(`@cursor/sdk`), with its sign-in, status, skills, usage and text generation,
and what a browser shows of it. It is t3code's `provider-cursor`, forked out of
the last copy of t3 (`vendor/t3code/UPSTREAM.md`, "Forked out of this folder")
by 42.10 (Linear CON-178) of project 42 ("The t3 fork"), with Muse Code's
(`packages/harness-muse`) in the same change.

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

The host does not register it, and its bundle holds none of it. Until 42.14
(CON-182), t3's lifted server reached its Node side statically
(`provider/builtInDrivers.ts` listed `CursorDriver`,
`provider/ProviderOrchestrationAdapterInfrastructure.ts` merged the SDK's
service and runner layers), and the host's bundle stubbed those modules. The
orchestration that took its place (`@consola/orchestration`) names no harness,
its `boundary.test.ts` walking every chain, so nothing the host runs reaches
this package: the host's bundle refuses any import of it (`refuseCursor` in
`packages/host/scripts/bundle.ts`) and fails on any `@cursor/sdk` in what it
writes (`packages/host/AGENTS.md`, "No harness the host does not register is
in its graph"). Its client side (`client`, `settings`) is still read in a browser, by
`@consola/conversation-client` (its `providerClients.ts`).

## The SDK is closed source

The Cursor SDK is Anysphere's, under Cursor's own licence: an ordinary npm
dependency of this package, which goes only where something loads it (root
`AGENTS.md`, "Licensing"; `.github/scripts/check-licenses.mjs`'
`CLOSED_SOURCE_SDKS` names it and its platform binaries, `LICENSE-EXCEPTION`
lets Consola be combined with it). No host registers this harness, so nothing
Consola builds or hands out carries the SDK: the desktop installer carries the
Claude Agent SDK's JavaScript alone (42.34, CON-202). The Cursor SDK joins it
when a host registers this harness, which takes three changes in
`@consola/host`: depend on this package, stop its bundles refusing it
(`refuseCursor` in `scripts/bundle.ts` and `scripts/bundle-machine.ts`, and the
check after each build that fails on `@cursor/sdk`), and add the SDK to
`MACHINE_RUN_TIME_PACKAGES` (`scripts/stage-machine.ts`). The stage then
carries it beside the machine host's bundle, with its `@cursor/sdk-<platform>`
helpers as real files, which the SDK finds by path.
Three things keep it where it belongs:

- **It loads in one place.** `src/server/sdk.ts` loads it at run time, with the
  `require` it makes beside itself (`createRequire(import.meta.url)`, which
  keeps the SDK's own chunks and native modules next to it), only when Cursor
  is used (`loadCursorSdk`, `loadCursorSqlite`). Every other file names the SDK
  as types alone (`import type`, `typeof import()`), so importing a module of
  this package loads no SDK code. `src/boundary.test.ts` keeps it so.
- **The browser reads the client side only.** Every browser build Consola
  makes refuses `@consola/harness-cursor/server…` and `/testing`, and any
  `@cursor/sdk` import (its platform packages too), naming the file
  (`browserBundleGuard`, `tools/closed-source-sdks.mjs`), and CI reads each
  build's output for the SDK's name or a string of its code
  (`SDK_FINGERPRINTS`). The SDK is a `dependencies` entry of this
  package and of no other (`.github/scripts/check-closed-source-sdks.mjs`).
- **The host's bundles refuse the Node side** (above).

t3's patch to it (`patches/@cursor__sdk@1.5.2.patch`, which among its changes
calls the two hooks `server/CursorAgentSdk.ts` sets: one hears the phase a
run's start is in, one may keep a background shell past its run) is named in
`pnpm-workspace.yaml`'s `patchedDependencies` by the package and its version,
so it applies here as it did in the copy. The hooks are global symbols the
patch and `server/CursorAgentSdk.ts` share (`Symbol.for("@cursor/sdk.…")`), so
their names are the patch's, not this package's.

## Two sides

- **The client side**, `src/client.ts`, `src/settings.ts` and
  `src/usageWindows.ts`, the entry points `./client` (`cursorClient`: its
  driver kind, label, model families, ACP registry id, settings form,
  environment field and icon, from harness-core's `defineProviderClient`; and
  `CURSOR_USAGE_WINDOWS`, the usage windows a Cursor plan reports, in the order
  a view shows them) and `./settings` (`CursorSettings`, the instance settings).
  It does no I/O and loads in a browser: `conversation-client` reads it from
  here (its `providerClients.ts`), and `shared`'s usage limits name and order
  Cursor's windows from it. t3's chat read it through `client-runtime`'s
  provider registry until 42.55 (CON-223) removed both.
- **The Node side**, every other source file: `./server` (`CursorDriver`, the
  adapter's constructor and options), `./server/CursorSdk` (the SDK's loader
  as a service), `./server/CursorAgentSdk` and
  `./server/CursorAgentSdkProcessRunner` (the agent runner, in process or in a
  worker process), `./server/worker` (the worker's program), `./server/accountUsage`,
  `./server/CursorAccountReader` and `./server/CursorUsageAccounts` (the
  account's usage), `./testing` (the adapter's parts, for tests), and what they
  reach in `src/server/`: sign-in and its credential store, status, skills,
  the workspace's MCP servers, usage limits and text generation.

## Where each file came from

Every file of `provider-cursor`, moved whole (`git mv`, its history follows),
with these changes:

- Every Effect key starts with `@consola/harness-cursor/` (t3's were
  `@t3tools/provider-cursor/server/…`), and so does the global symbol the SDK
  loader tags an SDK error's kind with (`sdkErrorKind`), which only this
  package reads.
- `src/usageWindows.ts` is `shared`'s `usageLimits.ts` `CURSOR_USAGE_WINDOWS`,
  which the server's usage limits and `shared`'s views read; `./client`
  exports it, and `shared` imports it from there.
- `skills.test.ts` and `adapter.test.ts` take `symlinksSupported` from
  `@consola/harness-testing/symlinks`, where they took `shared`'s
  `testing/symlinks`.
- **New:** `package.json` (Consola's: `@consola/harness-cursor`, version
  `0.0.0`, `vp test run`), `src/testing/` (the setup files t3's root test
  config ran for the package: `longTempDir.ts` and `providerEnv.ts`, copies of
  harness-testing's, and `gitEnv.ts`, over
  `@consola/harness-testing/gitRepositoryEnv`), `vite.config.ts`,
  `tsconfig.json` and `tsconfig.effect.json` (as `packages/harness-muse` has
  them), and `src/boundary.test.ts` (below).

42.51 (CON-219) gave t3's names in it Consola's: identifiers, messages and
temporary folders' prefixes (`consola-cursor-text-`). What keeps t3's name keeps
it for a reason (root `AGENTS.md`, "Vendored t3code"): above all the MCP server
t3's adapters give an agent (`t3-code`) and its tools (`t3_thread_send`, …),
which models are taught and records hold.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- no file, tests included, imports another workspace package than
  `@consola/harness-core` and `@consola/conversation`, each by its name or an
  entry point it exports, never a path inside it, but the tests and
  `src/testing/`, which may also import `@consola/harness-testing`'s entry
  points: no `@t3tools/*` (t3's `contracts`, `shared`, the lifted server), no
  other harness, nothing from `vendor/t3code`, nothing outside `src/`;
- the client side imports only harness-core's contract side (its root,
  `client`, `modelShortName` and `shared/` entry points), the wire, the modules
  of `effect` it lists (`CLIENT_EFFECT_MODULES`: `effect/Effect` and
  `effect/Schema`; the test fails on a listed one the side no longer uses) and
  other client-side files, never harness-core's `server/`, the SDK, a parser or
  a Node builtin, and refers to no global that reaches the machine
  (harness-core's `MACHINE_GLOBALS`);
- the Node side may also import harness-core's `server/` entry points, any
  module of `effect`, `jsonc-parser`, `yaml` and Node's builtins by their
  `node:` names, and the SDK as types;
- the SDK's code loads only through `server/sdk.ts`'s `createRequire`, and
  that loads only `@cursor/sdk` and `@cursor/sdk/sqlite`; no other file names
  `createRequire` (but `sdk.test.ts`, which stands in for it), and no file,
  tests included, imports the SDK but as types;
- no source file imports a test or `src/testing/`;
- every Effect key it declares starts with `@consola/harness-cursor/`;
- `package.json` is private and MIT, depends on harness-core, the wire,
  `effect`, the SDK, `jsonc-parser` and `yaml` alone (`@consola/harness-testing`
  in `devDependencies`, which CI's `lint` job requires of every package), and
  exports only source files that exist, `./client` and `./settings` the
  client side's.

Tests and `src/testing/` may also reach the machine and import the package's
`devDependencies`.

## How it is imported

By name, `@consola/harness-cursor/<entry>`, with a `workspace:*` dependency:
`@consola/conversation-client` (`providerClients.ts`, the client) and, under
`vendor/t3code`, `shared` (`usageLimits.ts`, the client's usage windows). The
lifted server (`t3`: `provider/builtInDrivers.ts` the driver,
`provider/ProviderOrchestrationAdapterInfrastructure.ts` the SDK's service and
runner, `policy/managedProviders.ts` and `settingsSecrets.ts` the client) and
`client-runtime` (`providerClients.ts`, the client) imported it too, until
42.14 (CON-182) and 42.55 (CON-223). The orchestration names no harness, and
the host registers its harnesses itself, never this one.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` for types, over the vendored
`tsconfig.base.json`, as harness-core does: `vite.config.ts` keeps t3's test
settings and its setup files, from `src/testing/`, and `tsconfig.json` extends
`tsconfig.effect.json`, a copy of t3's Effect language service rules.

```bash
pnpm --filter @consola/harness-cursor test        # vp test run
pnpm --filter @consola/harness-cursor typecheck   # effect-tsgo tsrs --noEmit
```

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it; a change to it affects
the vendored packages that import it, so CI's `vendor` job runs too. Its tests load
the SDK only through `server/sdk.ts`, as the code does (some stand in for the
loader: `vi.mock("./sdk.ts")`, a fake `createRequire`), and run a fake worker in a
child Node process where the runner needs one. Since 42.52 (CON-220), Biome, Oxlint
and CodeQL read it like Consola's own code (`biome.jsonc`, `oxlint.config.mts`,
`.github/workflows/codeql.yml`); the rules t3's code has a backlog of warn in the
forks alone, each with its Linear issue beside it (`oxlint.config.mts`, `FORKS`).
