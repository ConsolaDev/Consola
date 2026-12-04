# AGENTS.md

This file guides coding agents working in `packages/harness-opencode`
(`@consola/harness-opencode`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`.
Paths below are relative to `packages/harness-opencode`.

## What it is

OpenCode's harness: what runs a conversation on the person's `opencode`, built
on `@consola/harness-core`. It is t3code's `provider-opencode`, forked out of
the last copy of t3 by 42.9 (Linear CON-177) of project 42 ("The t3 fork"),
with Pi's (`@consola/harness-pi`) in the same change. `@consola/host` registers
it (`src/runtime/drivers.ts`, behind the CLI-credentials guard), as t3's lifted
server did (`provider/builtInDrivers.ts`) until 42.14 (CON-182);
`@consola/conversation-client` reads its client side (its
`providerClients.ts`).

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing"). OpenCode's SDKs are open source:
`@opencode-ai/sdk` (OpenCode 1) and `@opencode/client`, `@opencode/protocol`
and `@opencode/schema` (OpenCode 2).

## What it holds

Each entry point is a file of its own (`@consola/harness-opencode/<entry>`);
the package has no root.

- **The client side**, which a browser reads: `client` (`openCodeClient`:
  OpenCode's label, icon, settings form and the ACP registry ids it answers
  for) and `settings` (`OpenCodeSettings`, the instance's settings schema the
  form is drawn from). They do no I/O (below).
- **The server side**, Node code:
  - `server`: `OpenCodeDriver` (the driver the host registers: status probe,
    models, text generation, usage scan) and `OpenCodeAdapterV2Driver`, the
    run adapter, which drives OpenCode 1's server through its SDK or
    OpenCode 2's (`server/v2/`) through its own client.
  - `server/OpenCodeRuntime`: starts and reaches `opencode serve`, parses the
    CLI's output, and reads the providers and agents OpenCode resolves for a
    folder. `server/OpenCodeServerLedger`: the `opencode serve` processes it
    started, kept as entries in a folder and found again through `ps`. The host
    composes both (`src/runtime/orchestration.ts`).
  - `server/v2/adapter`, `server/v2/OpenCode2Client`, `server/v2/OpenCode2Server`
    and `server/v2/textGeneration`: OpenCode 2, one process serving every
    folder, shared across an instance's threads.
- `testing`: names the adapters use (the provider, its default instance's id,
  the SDK protocol, the MCP server's name), for tests elsewhere. It is Node code
  (it reads them from `server/adapter.ts`), and a test kit to the host's
  boundary test.

**It never reads OpenCode Go's key on its own.** The status probe's OpenCode
Go usage read (`server/usageLimits.ts`) takes the person's key from
OpenCode's `auth.json` and from its `opencode.db` (`node:sqlite`, which no
file system a host provides can stop) and sends it to `opencode.ai`. The
driver runs it only with usage access (`withUsageAccess(usageAccess, …)` in
`server/driver.ts`, harness-core's `server/usageLimits`), which its `create`
takes as an input. The host creates every driver with usage access refused
(`@consola/host`'s `AGENTS.md`, "The host never reads a CLI's login"), and its
`credentials.test.ts` reads `server/driver.ts` to check the read is still
behind that gate. Keep it there: a read of a CLI's login that no seam can turn
off is the host's to refuse, and it can refuse only what asks.

**A command's title is what the agent says it is for.** OpenCode's `bash` tool
takes a `description`, which the row shows from the moment the call starts
(`openCodeToolTurnItem`, through harness-core's `commandDescription`). With
none, the title is OpenCode's own. It is the agent's own words, so an approval
shows the command itself.

## Where each file came from

Every file of `provider-opencode`, moved whole (`git mv`, its history
follows), with these changes:

- Every Effect key starts with `@consola/harness-opencode/` (t3's with
  `@t3tools/provider-opencode/`): `OpenCodeRuntime`, `OpenCodeServerLedger`,
  `OpenCodeServerOwner`, `OpenCode2Client`, `OpenCode2Server`.
- Two tests took `contracts`' `DEFAULT_SERVER_SETTINGS` (`server/driver.test.ts`,
  `server/usage.test.ts`); they take harness-core's
  `DEFAULT_PROVIDER_HOST_SETTINGS`, the part of the server's settings a
  harness reads, so no file imports a `@t3tools` package.
- `package.json` is the package's own, at t3's versions of the SDKs (its
  `@t3tools/contracts` and `@t3tools/shared` dependencies gone: no source file
  imported either).
- **New:** `src/testing/`, the setup files t3's root test config ran for the
  package (`longTempDir.ts` and `providerEnv.ts`, copies as harness-core's,
  and `gitEnv.ts`, over `@consola/harness-testing/gitRepositoryEnv`);
  `vite.config.ts` and `tsconfig.json` (below); `src/boundary.test.ts`
  (below).

`server/driver.ts`, the usage-access gate's file, is t3's code.
42.51 (CON-219) gave t3's names in it Consola's: identifiers, messages and
temporary folders' prefixes (`consola-…`). What keeps t3's name keeps it for a
reason (root `AGENTS.md`, "The packages forked out of t3code"): above all the
MCP server t3's adapters give an agent (`t3-code`) and its tools
(`t3_thread_send`, …), which models are taught and records hold.

`pnpm-workspace.yaml` overrides `effect` under `@opencode/client`,
`@opencode/protocol` and `@opencode/schema` to the workspace's Effect: OpenCode
2 pins an exact Effect, and its schemas fail to decode under a second copy of
it. The overrides name the SDKs, so they hold for this package as they did for
t3's.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- no file, tests included, imports another workspace package than
  `@consola/harness-core` and `@consola/conversation`, each by its name or an
  entry point, never a path inside it: no `@t3tools/*` package, no lifted
  server (`t3`), no other harness, nothing outside `src/`;
- **the client side** (`client.ts`, `settings.ts`) imports only
  `@consola/conversation`, harness-core's contract side (its root, `client`,
  `modelShortName` and `shared/` entries, never `server/`), the modules of
  `effect` it lists (`CLIENT_EFFECT_MODULES`) and each other, and refers to no
  global that reaches the machine: it loads in a browser, as
  `conversation-client` (42.24) will read it;
- **the server side** (every other source file) imports only those two,
  `effect`, OpenCode's four SDKs, Node's builtins by their `node:` names and
  its own source files, never test code;
- every Effect key it declares starts with `@consola/harness-opencode/`;
- `package.json` is private and MIT, depends on those two packages, `effect`
  and the SDKs alone, and exports only source files that exist, each under its
  own name, with no root.

Tests, their kits (`*.testkit.ts`, `*.fixture.ts`) and `src/testing/` may also
import `@consola/harness-testing`, the package's `devDependencies` and its
SDKs. `@consola/harness-testing` is for tests only, so it is a devDependency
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
Vite+ for tests and `effect-tsgo` (a root devDependency) for types, over the
root's `tsconfig.base.json`, as harness-core does:

- `vite.config.ts`: t3's test settings (a node environment, 60 s timeouts, the
  timers it fakes, no retries) and its setup files, from `src/testing/`;
- `tsconfig.json` extends the root's base alone: t3's compiler options and its
  Effect language service rules, whose overrides for tests and test kits match
  paths from the root, so they reach the package's tests and test kits.

```bash
pnpm --filter @consola/harness-opencode test        # vp test run
pnpm --filter @consola/harness-opencode typecheck   # effect-tsgo tsrs --noEmit
```

Its tests need no `opencode`: they run fake servers and CLIs, and a fixture of
an isolated OpenCode data folder (`server/usage.fixture.ts`).

CI checks it in the per-package matrix (`.github/scripts/ci-scope.mjs`), and
`pnpm test` runs it. Since 42.52 (CON-220), Biome, Oxlint and CodeQL read it
like Consola's own code (`biome.jsonc`, `oxlint.config.mts`,
`.github/workflows/codeql.yml`); the rules t3's code has a backlog of warn in
the forks alone, each with its Linear issue beside it (`oxlint.config.mts`,
`FORKS`).
