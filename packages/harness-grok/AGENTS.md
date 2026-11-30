# AGENTS.md

This file guides coding agents working in `packages/harness-grok`
(`@consola/harness-grok`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/harness-grok`.

## What it is

Grok's harness: what runs a conversation on the person's `grok`, built on the
shared ACP adapter (`@consola/harness-acp`) over `@consola/harness-core`. It
starts `grok agent stdio` and speaks the Agent Client Protocol to it, with xAI's
extensions to the protocol (subagents, background tasks, plans, rate limits); it
has no SDK.

It is t3code's `provider-grok`, forked out of the last copy of t3
(`vendor/t3code/UPSTREAM.md`, "Forked out of this folder") by 42.8 (Linear
CON-176) of project 42 ("The t3 fork"), with the other three harnesses built on
the shared ACP adapter (`@consola/harness-acp`) in the same change:
`@consola/harness-kiro`, `@consola/harness-fx` and
`@consola/harness-acp-registry`. `@consola/host` does not register it (the host
offers Claude, Codex, OpenCode, Pi and the ACP registry); the lifted server does
(`provider/builtInDrivers.ts`), and `@consola/conversation-client` reads its
client side (its `providerClients.ts`).

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

## What it holds

Each entry point is a file of its own (`@consola/harness-grok/<entry>`); the
package has no root.

- **The client side**, which a browser reads: `client` (`grokClient`: Grok's
  label, icon and settings form, and the ACP registry id it answers for,
  `grok-build`) and `settings` (`GrokSettings`, the instance's settings schema
  the form is drawn from). They do no I/O (below).
- **The server side**, Node code:
  - `server`: `GrokDriver` (the driver: status probe, models, slash commands,
    skills, text generation, usage, updates) and the usage limits' reader
    (`GROK_USAGE_URL`, `GrokUsageResponse`, `grokUsageResponseToLimits`), which
    the lifted server's `usage/cliproxyApi.ts` imports. The run adapter
    (`server/adapter.ts`) is harness-acp's `makeAcpAdapterV2` with Grok's
    flavour; `server/acpSupport.ts` builds the launch (`grok agent stdio`, with
    the permission mode a runtime mode asks for) and `server/xaiAcpExtension.ts`
    reads xAI's extensions.
  - `server/usage`: Grok's session transcripts and the usage read from them, for
    a usage scan.
  - `testing`: internals t3's own replay tests and fixture recorder drive
    directly (no file in Consola imports it).

**Its login, behind usage access.** Grok's usage limits and account
(`readGrokAccount`, `server/usageLimits.ts`) read the person's `auth.json` (in
`GROK_HOME`, else `~/.grok`) and send its key as a bearer token to
`cli-chat-proxy.grok.com`; the driver runs that only with an instance's usage
access (`server/driver.ts`, `usageAccess`), which `@consola/host` refuses every
harness. The host registers no Grok instance anyway.

## Where each file came from

Every file of `provider-grok`, moved whole (`git mv`, its history follows) but
`tsconfig.json`, which the package's own replaced (below), with these changes:

- It declares no Effect key, so none was renamed.
- `server/acpSupport.ts` read `HostProcess.Platform` (a `Context.Reference` with
  a default) under `Effect.provide(NodeServices.layer)`, which provides no such
  reference and so changed nothing: the provide is gone, and with it the one
  source import of `@effect/platform-node`, which the copy listed only among the
  devDependencies.
- `package.json` is the package's own: `@consola/acp-protocol` is a dependency
  (the copy listed it among the devDependencies, though the source imports it),
  and `@t3tools/contracts` and `@t3tools/shared` are gone (no source file
  imported either).
- **New:** `src/testing/`, the setup files t3's root test config ran for the
  package (`longTempDir.ts` and `providerEnv.ts`, copies as harness-core's, and
  `gitEnv.ts`, over `@consola/harness-testing/gitRepositoryEnv`);
  `vite.config.ts`, `tsconfig.json` and `tsconfig.effect.json` (below);
  `src/boundary.test.ts` (below).

42.51 (CON-219) gave t3's names in it Consola's: identifiers, environment
variables, log labels, messages and the client names. What keeps t3's name keeps
it for a reason (root `AGENTS.md`, "Vendored t3code"): above all the MCP server
t3's adapters give an agent (`t3-code`) and its tools (`t3_thread_send`, …),
which models are taught and records hold.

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
  `effect`, Node's builtins by their `node:` names and its own source files,
  never test code: it speaks ACP to its CLI and has no SDK;
- every Effect key it declares starts with `@consola/harness-grok/` (it declares
  none);
- `package.json` is private and MIT, depends on those four packages and `effect`
  alone, and exports only source files that exist, each under its own name, with
  no root.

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
pnpm --filter @consola/harness-grok test        # vp test run
pnpm --filter @consola/harness-grok typecheck   # effect-tsgo tsrs --noEmit
```

Its tests need no `grok`: they drive a fake agent over ACP
(`server/testFixtures/grok-model-selection-agent.mjs`, Grok's model and effort
contract) and fake CLIs from `@consola/harness-testing`.

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it. No vendored package
imports it any more (`client-runtime` did, until 42.55, CON-223). Since 42.52
(CON-220), Biome, Oxlint and CodeQL read it like Consola's own code
(`biome.jsonc`, `oxlint.config.mts`, `.github/workflows/codeql.yml`); the rules
t3's code has a backlog of warn in the forks alone, each with its Linear issue
beside it (`oxlint.config.mts`, `FORKS`). CodeQL's ReDoS alerts in
`provider-grok` (Linear CON-97) came back then, two: a model's bullet in `grok
models`' output (`server/status.ts`, `bulletLine`) and a subagent's meta and
result blocks (`server/xaiAcpExtension.ts`, `withoutTaggedSpans`) are now read
in one pass, each answering as the expression it replaced did.
