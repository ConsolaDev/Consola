# AGENTS.md

This file guides coding agents working in `packages/harness-muse`
(`@consola/harness-muse`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/harness-muse`.

## What it is

Muse Code as a harness: its driver and run adapter over the Muse SDK
(`@muse-code/sdk`, MIT), and what a browser shows of it. It is t3code's
`provider-muse`, forked out of the last copy of t3 (`vendor/t3code/UPSTREAM.md`,
"Forked out of this folder") by 42.10 (Linear CON-178) of project 42 ("The t3
fork"), with Cursor's (`packages/harness-cursor`) in the same change.

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

The host does not register it. t3's lifted server still lists its driver
(`provider/builtInDrivers.ts`), so the host's runtime and bundle hold its Node
side, but the host hydrates only its session's harness (`hostDriverFor`,
`packages/host/AGENTS.md`), and a Muse session is no harness of the host's.

## Two sides

- **The client side**, `src/client.ts` and `src/settings.ts`, the entry points
  `./client` (`museClient`: its driver kind, label, model families, settings
  form and icon, from harness-core's `defineProviderClient`) and `./settings`
  (`MuseSettings`, the instance settings, which the client's form and the
  driver share). It does no I/O and loads in a browser:
  `conversation-client` reads it from here (its `providerClients.ts`), as t3's
  chat read it through `client-runtime`'s provider registry until 42.55
  (CON-223) removed both.
- **The Node side**, every other source file: `./server` (`MuseDriver`, the
  driver t3's server lists), `./server/usage` (the usage reader over Muse's
  session files) and `./testing` (the SDK host's launch helpers, the
  version parser, the driver, the usage home and the adapter, for tests), and
  what they reach in `src/server/`: the adapter (`adapter.ts`), the SDK host
  that spawns `muse serve` (`sdk.ts`), its protocol (`protocol.ts`), the model
  catalog, status, maintenance, usage limits, item presentation and text
  generation.

A browser reads the client side only. Every browser build Consola makes
refuses `@consola/harness-muse/server…` and `/testing`, and any file under
`src/server…` or `src/testing…` however it was reached, naming the file
(`browserBundleGuard`, `tools/closed-source-sdks.mjs`). It does not refuse a
path to another file, so the Node side stays under those two folders.

## Where each file came from

Every file of `provider-muse`, moved whole (`git mv`, its history follows),
with these changes:

- Every Effect key starts with `@consola/harness-muse/` (t3's was
  `@t3tools/provider-muse/server/MuseUsageHome`).
- `src/server/formatDuration.ts` is `shared`'s `orchestrationTiming.ts`
  `formatDuration`, with its test, which only Muse's adapter read (a retry's
  delay). `shared` keeps `deriveSubagentElapsedMs` in `orchestrationTiming.ts`,
  which t3's views read, and with it the views' own `formatDuration`
  (`shared`'s translated `orchestrationTimingCopy.ts`); neither reached
  Consola, and both stayed with t3 in 42.54 (CON-222).
- `driver.test.ts` hands the test host harness-core's
  `DEFAULT_PROVIDER_HOST_SETTINGS`, where it handed `contracts`'
  `DEFAULT_SERVER_SETTINGS`, so the package imports no `contracts`.
- **New:** `package.json` (Consola's: `@consola/harness-muse`, version `0.0.0`,
  `vp test run`), `src/testing/` (the setup files t3's root test config ran
  for the package: `longTempDir.ts` and `providerEnv.ts`, copies of
  harness-testing's, and `gitEnv.ts`, over
  `@consola/harness-testing/gitRepositoryEnv`), `vite.config.ts`,
  `tsconfig.json` and `tsconfig.effect.json` (below), and
  `src/boundary.test.ts` (below).

42.51 (CON-219) gave t3's names in it Consola's: identifiers, messages,
temporary folders' prefixes and the client name the SDK is told (`consola`,
"Consola"). What keeps t3's name keeps it for a reason (root `AGENTS.md`,
"Vendored t3code"): above all the MCP server t3's adapters give an agent
(`t3-code`) and its tools (`t3_thread_send`, …), which models are taught and
records hold.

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
  other client-side files, never harness-core's `server/`, the SDK or a Node
  builtin, and refers to no global that reaches the machine (harness-core's
  `MACHINE_GLOBALS`);
- the Node side may also import harness-core's `server/` entry points, any
  module of `effect`, the Muse SDK and Node's builtins by their `node:` names;
- no source file imports a test or `src/testing/`;
- every Effect key it declares starts with `@consola/harness-muse/`;
- `package.json` is private and MIT, depends on harness-core, the wire,
  `effect` and the Muse SDK alone (`@consola/harness-testing` in
  `devDependencies`, which CI's `lint` job requires of every package), and
  exports only source files that exist, `./client` and `./settings` the
  client side's.

Tests and `src/testing/` may also reach the machine and import the package's
`devDependencies`.

## How it is imported

By name, `@consola/harness-muse/<entry>`, with a `workspace:*` dependency:
`@consola/conversation-client` (`providerClients.ts`, the client). Under
`vendor/t3code`, the lifted server (`t3`: `provider/builtInDrivers.ts` the
driver, `policy/managedProviders.ts` and `settingsSecrets.ts` the client) and
`client-runtime` (`providerClients.ts`, the client) imported it, until 42.14
(CON-182) and 42.55 (CON-223). The orchestration names no harness, and the
host registers its harnesses itself, never this one yet.

## The SDK and its patch

`@muse-code/sdk` 1.4.6 is MIT, so nothing keeps it out of a bundle. t3's patch
to it (`patches/@muse-code__sdk@1.4.6.patch`: an `onProcessExit` option, the
`muse serve` process's raw exit, before its inherited output drains) is named in `pnpm-workspace.yaml`'s
`patchedDependencies` by the package and its version, so it applies here as it
did in the copy.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` for types, over the vendored
`tsconfig.base.json`, as harness-core does:

- `vite.config.ts`: t3's test settings (a node environment, 60 s timeouts, the
  timers it fakes, no retries) and its setup files, from `src/testing/`;
- `tsconfig.json` extends `tsconfig.effect.json`, a copy of t3's Effect
  language service rules, whose overrides match paths from the file that
  declares them.

```bash
pnpm --filter @consola/harness-muse test        # vp test run
pnpm --filter @consola/harness-muse typecheck   # effect-tsgo tsrs --noEmit
```

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it. No vendored package
imports it any more (`client-runtime` did, until 42.55, CON-223). Since 42.52
(CON-220), Biome, Oxlint and CodeQL read it like Consola's own code
(`biome.jsonc`, `oxlint.config.mts`, `.github/workflows/codeql.yml`); the rules
t3's code has a backlog of warn in the forks alone, each with its Linear issue
beside it (`oxlint.config.mts`, `FORKS`).
