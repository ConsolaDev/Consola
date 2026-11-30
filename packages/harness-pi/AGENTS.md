# AGENTS.md

This file guides coding agents working in `packages/harness-pi`
(`@consola/harness-pi`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/harness-pi`.

## What it is

Pi's harness: what runs a conversation on the person's `pi`, built on
`@consola/harness-core`. It speaks RPC over stdio with `pi --mode rpc`, and
has no SDK. It is t3code's `provider-pi`, forked out of the last copy of t3
(`vendor/t3code/UPSTREAM.md`, "Forked out of this folder") by 42.9 (Linear
CON-177) of project 42 ("The t3 fork"), with OpenCode's
(`@consola/harness-opencode`) in the same change. `@consola/host` registers it
(`src/runtime/drivers.ts`, behind the CLI-credentials guard), and so does the
lifted server (`provider/builtInDrivers.ts`); `client-runtime` reads its client
side.

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

## What it holds

Each entry point is a file of its own (`@consola/harness-pi/<entry>`); the
package has no root.

- **The client side**, which a browser reads: `client` (`piClient`: Pi's
  label, icon, settings form and the ACP registry id it answers for) and
  `settings` (`PiSettings`, the instance's settings schema the form is drawn
  from). They do no I/O (below).
- **The server side**, Node code:
  - `server`: `PiDriver` (the driver the host registers: status probe,
    models, commands, text generation, usage scan) and `PiAdapterV2Driver`,
    the run adapter, which starts `pi --mode rpc` (`server/mcpInjection.ts`
    builds the launch) and speaks its LF-delimited JSON frames
    (`server/rpc.ts`).
  - `server/usage`: Pi's session transcripts and the usage read from them,
    and where Pi keeps them (`piHome`, `resolvePiSessionsDir`), which the
    lifted server's `project/AgentSessionScanner.ts` reads.
  - `server/mcpExtensionSource.ts`: the source of a Pi extension, as text,
    that the adapter writes into its cache folder (`server/mcpInjection.ts`)
    and Pi loads, to reach t3's MCP tools. Its own imports (Pi's `@earendil-works/pi-coding-agent`,
    `typebox`) are inside that string and resolve from the person's Pi
    install, never from this package.

**It reads no login.** Its status probe asks Pi (`pi auth check`,
`server/status.ts`), and Pi reads its own sign-in. `@consola/host`'s
`AGENTS.md` ("The host never reads a CLI's login") lists it so.

## Where each file came from

Every file of `provider-pi`, moved whole (`git mv`, its history follows), with
these changes:

- It declares no Effect key, so none was renamed.
- `server/driver.test.ts` took `contracts`' `DEFAULT_SERVER_SETTINGS`; it
  takes harness-core's `DEFAULT_PROVIDER_HOST_SETTINGS`, the part of the
  server's settings a harness reads.
- `server/adapter.test.ts` read `client-runtime`'s `work-log/itemDetail.ts` by
  a relative path into the copy, for the text t3's client shows for a tool
  row (`turnItemOutputText`). A harness imports no client package, so it reads
  that function's `dynamic_tool` case where the client reads it too:
  `@consola/harness-core/shared/toolOutputText` (`dynamicToolItemOutputText`),
  moved there by 42.24 (CON-192), when `@consola/conversation-client` took
  the rest of `turnItemOutputText`. (42.9 kept a copy beside the test,
  `turnItemOutputText.testkit.ts`, which went then, so the two never drift.)
- `package.json` is the package's own (its `@t3tools/contracts` and
  `@t3tools/shared` dependencies gone: no source file imported either).
- **New:** `src/testing/`, the setup files t3's root test config ran for the
  package (`longTempDir.ts` and `providerEnv.ts`, copies as harness-core's,
  and `gitEnv.ts`, over `@consola/harness-testing/gitRepositoryEnv`);
  `vite.config.ts`, `tsconfig.json` and `tsconfig.effect.json` (below);
  `src/boundary.test.ts` (below).

42.51 (CON-219) gave t3's names in it Consola's: identifiers, messages and the
variables Pi's extension reads (`CONSOLA_MCP_URL`, `CONSOLA_MCP_BEARER_TOKEN`,
`CONSOLA_PI_RUNTIME_MODE`, `CONSOLA_THREAD_ID`), written by the same package.
What keeps t3's name keeps it for a reason (root `AGENTS.md`, "Vendored
t3code"): above all the MCP server t3's adapters give an agent (`t3-code`) and
its tools (`t3_thread_send`, …), which models are taught and records hold. The
file the harness writes Pi's extension to (`pi-consola-mcp-extension.ts`) and the
command the extension registers (`/consola-service-tier`) are Consola's, as both
are written afresh at every launch.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- no file, tests included, imports another workspace package than
  `@consola/harness-core` and `@consola/conversation`, each by its name or an
  entry point, never a path inside it: no `@t3tools/*` package, no lifted
  server (`t3`), no other harness, nothing from `vendor/t3code`, nothing
  outside `src/`;
- **the client side** (`client.ts`, `settings.ts`) imports only
  `@consola/conversation`, harness-core's contract side (its root, `client`,
  `modelShortName` and `shared/` entries, never `server/`), the modules of
  `effect` it lists (`CLIENT_EFFECT_MODULES`) and each other, and refers to no
  global that reaches the machine: it loads in a browser, as
  `conversation-client` (42.24) will read it;
- **the server side** (every other source file) imports only those two,
  `effect`, Node's builtins by their `node:` names and its own source files,
  never test code, and no other package: Pi has no SDK;
- every Effect key it declares starts with `@consola/harness-pi/`;
- `package.json` is private and MIT, depends on those two packages and
  `effect` alone, and exports only source files that exist, each under its own
  name, with no root.

Tests, their kits (`*.testkit.ts`) and `src/testing/` may also import
`@consola/harness-testing` and the package's `devDependencies`.
`@consola/harness-testing` is for tests only, so it is a devDependency
(`.github/scripts/check-test-only-packages.mjs`, in CI's `lint` job). A browser
bundle never takes the server side: every browser build Consola makes lets in
only a harness's `client` and `settings` entries, and refuses every other entry
and any file under its `src/server…` or `src/testing…` however it was reached
(`browserBundleGuard`, `tools/closed-source-sdks.mjs`). It does not refuse a
path to another file, so the Node side stays under those two folders. A new
client entry joins `HARNESS_CLIENT_ENTRIES` there, and this package's
`CLIENT_FILES`.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` for types, over the vendored
`tsconfig.base.json`, as harness-core does:

- `vite.config.ts`: t3's test settings (a node environment, 60 s timeouts, the
  timers it fakes, no retries) and its setup files, from `src/testing/`;
- `tsconfig.json` extends `tsconfig.effect.json`, a copy of t3's Effect
  language service rules, whose overrides for tests and test kits match paths
  from the file that declares them.

```bash
pnpm --filter @consola/harness-pi test        # vp test run
pnpm --filter @consola/harness-pi typecheck   # effect-tsgo tsrs --noEmit
```

Its tests need no `pi`: they drive a fake Pi over its RPC frames, and run the
MCP extension's source in a VM, its imports taken out, against a fake of Pi's
extension API (`server/mcpBridge.testkit.ts`).

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it; a change to it
affects the vendored packages that import it (the lifted server,
`client-runtime`), so CI's `vendor` job runs too. Since 42.52 (CON-220),
Biome, Oxlint and CodeQL read it like Consola's own code (`biome.jsonc`,
`oxlint.config.mts`, `.github/workflows/codeql.yml`); the rules t3's code
has a backlog of warn in the forks alone, each with its Linear issue
beside it (`oxlint.config.mts`, `FORKS`).
