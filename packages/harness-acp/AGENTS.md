# AGENTS.md

This file guides coding agents working in `packages/harness-acp`
(`@consola/harness-acp`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/harness-acp`.

## What it is

The shared adapter the Agent Client Protocol harnesses are built on: Grok, Kiro,
FX, the ACP registry (Claude ACP, Copilot, Devin, Droid, Kimi and others) and
Antigravity. Each of them is a thin layer over it: which binary to start, how to
sign in, its own extensions to the protocol. This package runs the rest: the
agent process and its ACP connection, the session, the turn, and the mapping of
ACP's updates onto harness-core's events. It is t3code's `provider-acp`, forked
out of the last copy of t3 (`vendor/t3code/UPSTREAM.md`, "Forked out of this
folder") by 42.7 (Linear CON-175) of project 42 ("The t3 fork").

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

## What it holds

All of it is Node code, under `src/server/`. Each file is an entry point of its
own (`@consola/harness-acp/server/<file>`, as `@t3tools/provider-acp/server/<file>`
was); the package has no root and no `client` subpath (a harness's labels and
icons are each harness's own `client`).

- `AcpSessionRuntime`: the agent process and its session. It spawns the CLI
  in its own process group (a Linux cgroup where it can, with a ledger of the
  POSIX processes it owns, so a stop ends the whole tree; the process tree it
  reads is harness-core's, `@consola/harness-core/server/posixProcessTree`,
  whose types it names `AcpPosixProcessIdentity` and
  `AcpPosixProcessTreeController`), opens the ACP
  connection over its stdio (`@consola/acp-protocol/client`), initializes,
  picks an auth method (`selectAcpAgentAuthMethod`), creates, loads or resumes
  the session, and streams its events. It is the package's one Effect service
  (`AcpSessionRuntime`, with `make` and `layer`).
- `adapter`: `makeAcpAdapterV2`, harness-core's `ProviderAdapterV2` over a
  session runtime, with the hooks a harness fills (`AcpAdapterV2Flavor`: its
  driver and capabilities, how it builds a prompt and its attachments, how it
  reads a failure or a sign-in, its extensions to the protocol) and the turn's
  bookkeeping (tool calls, edits and their diffs, subagents, usage,
  continuation after a settled turn).
- `clientPolicy`: what the client side of ACP grants the agent: which file
  reads and writes, terminal commands and permission requests are approved by
  the runtime mode and which ask the person (`acpPermissionDisposition`,
  `acpClientExecuteDisposition`, `makeAcpClientPolicyGrants`), with symlinks
  resolved before a path is judged.
- `clientTerminals`: the terminals the client runs for the agent
  (`makeAcpClientTerminals`), their output buffers and exit status.
- `elicitationForm`: an elicitation's JSON schema read as a form of questions
  (`parseElicitationForm`).
- `mcpOverAcpBridge`: MCP servers reached over the ACP connection
  (`makeAcpMcpOverAcpBridge`), and `mcpResponsePayloads.ts` beside it, which
  reads an MCP HTTP answer (JSON or server-sent events) as a stream of payloads.
- `runtimeModel`: ACP's session updates parsed into the runtime's model (tool
  calls and their state, plans, permission requests, modes, config options,
  agent terminals) and the decisions over it (when a tool call's update is
  worth emitting, replay during a session load).
- `sessionConfig`: a session's config options as harness-core's provider
  option descriptors (`acpProviderOptionDescriptors`), with two names of t3's
  own: the option id `_t3/session-mode` (the agent's session mode, offered as
  one more option) and the option value `_t3/empty` (an agent's empty choice,
  since a choice's id may not be empty). Neither reaches the agent: the
  adapter turns a `_t3/session-mode` pick into the runtime's `setMode` (unless
  the agent offers a config option of that very id) and `_t3/empty` back into
  `""` before it sets an option. They live on Consola's own wire instead: in a
  model selection's `options` (`ModelSelection.options`), which a thread
  stores with its model selection, and the lifted server's
  `mcp/delegatedTaskModes.ts` matches `_t3/session-mode`. So 42.51's rename
  (CON-219) has to migrate the selections already stored, not only the
  constants.
- `nativeLogging`: the ACP traffic written to the provider's native log
  (`makeAcpNativeLoggerFactory`).
- `stderr`: the tail of the agent's stderr, cleaned for a failure's message.

Who imports it, by these entry points: the four ACP harnesses,
`@consola/harness-acp-registry`, `@consola/harness-fx`, `@consola/harness-grok`
and `@consola/harness-kiro` (`packages/harness-<name>`, forked out of t3's
`provider-acp-registry`, `provider-fx`, `provider-grok` and `provider-kiro` by
42.8, CON-176); `@consola/harness-antigravity` (`packages/harness-antigravity`,
the lifted server's Antigravity files, forked out by 42.13, CON-181); and one
more of the lifted server's own files, `mcp/delegatedTaskModes.ts`
(`vendor/t3code/apps/server/src`). Each depends on it
(`"@consola/harness-acp": "workspace:*"`). The host imports nothing of it
itself; it reaches it through the ACP registry, which it registers
(`@consola/harness-acp-registry/server` and its `AcpRegistrySupport`), and
through the lifted server it runs, whose built-in driver list
(`provider/builtInDrivers.ts`, from `ProviderInstanceRegistryHydration.ts`)
names the Antigravity (`@consola/harness-antigravity/server`), Grok, Kiro and
FX drivers, none of which the host registers. Claude's adapter does not reach
it: the process tree `process/providerProcesses.ts` reads for it is
harness-core's.

## Where each file came from

Every file of `provider-acp`, moved whole (`git mv`, its history follows) but
`tsconfig.json`, which the package's own replaced (below), with these changes:

- Its one Effect key is `@consola/harness-acp/server/AcpSessionRuntime` (t3's
  was `@t3tools/provider-acp/server/AcpSessionRuntime`).
- **To `harness-core`:** the POSIX process tree reader that was in
  `AcpSessionRuntime.ts` (the process identity and controller types, the Linux
  `/proc` reader, `posixProcessIsZombie`, `makePosixProcessTreeController`) is
  `@consola/harness-core/server/posixProcessTree`, since the lifted server's
  `process/providerProcesses.ts`, which Claude's adapter reads, uses it too,
  and a harness that is not ACP never imports this package. The runtime keeps
  its `Acp`-named types as aliases of harness-core's, and words harness-core's
  refusal of a platform (`PosixProcessTreeUnsupportedError`) as its own
  `AcpProcessGroupTerminationError`, as before.
- **Since the fork** (42.13, CON-181): a call pending when the connection ends
  fails with the end the runtime recorded (`terminationErrorRef`, the agent's exit
  and its stderr), not as interrupted. The end closes the runtime's scope, and the
  RPC client resumes the calls still pending as interrupted, which could come
  before the end's own error reached them, so Antigravity's install read an agent
  that aborted as cancelled (`runLoggedRequest`). A stop the runtime was asked for
  records no end, so its calls are still interrupted. `AcpSessionRuntime.test.ts`
  holds both halves of the fix in an order it sets, never on the clock. An agent
  reads `initialize` and is aborted by the test once its stderr is read, while a
  `sleep` it started keeps its stdout open, so the connection ends by its writer
  with the exit already known: that fails without `acp-protocol`'s half (a failed
  write named by the agent's exit), and runs ten times more whichever way the end
  reaches the call. A request pending when the runtime's scope closes, after the
  runtime recorded an end and before the end reached the request (`onTermination`
  holds it there), fails without this half; a stop with no end leaves it
  interrupted.
- **From `shared`:** `src/server/mcpResponsePayloads.ts`, with its test, moved
  whole: only the MCP-over-ACP bridge read it, so it is this package's, not
  harness-core's (which holds what two or more harnesses share).
- `package.json`: `@consola/acp-protocol` is a dependency (the copy listed
  it among the devDependencies, though the source imports it);
  `contracts` and `shared` are gone, and `@effect/platform-node`, which only
  tests use, stays a devDependency.
- **New:** `src/testing/`, the setup files t3's root test config ran for the
  package: copies of `longTempDir.ts` and `providerEnv.ts`, as harness-core
  has, and `gitEnv.ts`, which unsets an inherited `GIT_DIR` with
  `@consola/harness-testing/gitRepositoryEnv` rather than another copy of
  `shared`'s; `vite.config.ts`, `tsconfig.json` and `tsconfig.effect.json`
  (below); `src/boundary.test.ts` (below).

Names, tags, error classes and log labels are t3's until 42.51 (CON-219).

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- among workspace packages, no file imports anything but
  `@consola/harness-core`, `@consola/conversation` and `@consola/acp-protocol`,
  each by its name or an entry point it exports, never a path inside it: no
  `@t3tools/*`, nothing from `vendor/t3code` (the lifted server included), no
  harness (the ACP harnesses build on this package, never the other way);
  nothing outside `src/`; no SDK;
- a source file (outside `src/testing/`, not a test) imports only those three,
  `effect`, `diff`, Node's builtins by their `node:` names and its own source
  files, never test code;
- every Effect key it declares starts with `@consola/harness-acp/`;
- `package.json` is private and MIT (with t3's `LICENSE` beside it), depends
  on those five packages alone, and exports only `src/server/` source files
  that exist, each under its own name, with no root.

Tests and `src/testing/` may also import the package's `devDependencies` and,
of the workspace's test kits, `@consola/harness-testing`, a devDependency (CI's
`lint` job fails a package that lists it anywhere else). Today only the setup
reads it (`gitEnv.ts`): `provider-acp`'s tests never used `provider-testing`,
and each builds what it needs (a terminal runs Node itself,
`process.execPath`).

So an ACP harness that imports this package reaches nothing its own boundary
test refuses: `harness-grok`, `harness-kiro`, `harness-fx` and
`harness-acp-registry` (42.8) each import `harness-core`, `conversation`,
`acp-protocol` and this package alone among workspace packages, and so does
`harness-antigravity` (42.13).

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` for types, over the vendored
`tsconfig.base.json`, as harness-core does:

- `vite.config.ts`: t3's test settings (a node environment, 60 s timeouts, the
  timers it fakes, no retries) and its setup files, from `src/testing/`. Its
  tests ran under `vendor/t3code`'s root config (`--config ../../vite.config.ts`)
  before the fork;
- `tsconfig.json` extends `tsconfig.effect.json`, a copy of t3's Effect
  language service rules, whose overrides match paths from the file that
  declares them, which `vendor/t3code`'s copy cannot reach from here.

```bash
pnpm --filter @consola/harness-acp test        # vp test run
pnpm --filter @consola/harness-acp typecheck   # effect-tsgo tsrs --noEmit
```

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it; a change to it
affects every vendored package that depends on it, so CI's `vendor` job runs
too. Biome, Oxlint and CodeQL skip the package, as they skip `vendor/`, until
42.52 (CON-220) brings the forks under them (`biome.jsonc`,
`oxlint.config.mts`, `.github/workflows/codeql.yml`). CodeQL's ReDoS alerts in
`provider-acp` (Linear CON-97) come back then.
