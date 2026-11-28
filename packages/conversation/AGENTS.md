# AGENTS.md

This file guides coding agents working in `packages/conversation`
(`@consola/conversation`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude
Code reads it too. The repository's guide is the root `AGENTS.md`. Paths below
are relative to `packages/conversation`.

## What it is

A conversation's wire: what a host and its clients say to each other about a
thread. It is t3code's thread protocol, which Consola keeps as its own, forked
out of the last copy of t3 (`vendor/t3code/UPSTREAM.md`, "Forked out of this
folder") by 42.2 (Linear CON-170) of project 42 ("The t3 fork"):

- the thread's ids (`ThreadId`, `TurnItemId`, `CommandId`, …);
- t3's 26 item kinds (`OrchestrationV2TurnItem`), the thread's projection, its
  shell and its stored events;
- the commands a client dispatches (`OrchestrationV2Command`) and the stream
  items it reads (`OrchestrationV2ThreadStreamItem`);
- the thread's RPC methods: `WsThreadRpcGroup` (every `orchestration.*` method
  and the four `mcpApps.*` ones, with `RpcScopeAuthorization`),
  `ORCHESTRATION_V2_WS_METHODS`, `MCP_APPS_WS_METHODS` and the orchestration
  protocol's version (`ORCHESTRATION_PROTOCOL_VERSION` and where it travels);
- MCP apps' shapes (`mcpApps.ts`) and checks (`mcpApp.ts`: an app's resource
  URI, its content security policy, the documents' bootstraps);
- the helpers both ends use to read the wire the same way: the socket's frame
  parts, the bounded snapshot, deduplicated bodies, a run's failure, the manual
  continuation and the timeline (the entry points below).

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code, and it
is a contract other people build against (root `AGENTS.md`, "Licensing").

## Where each file came from

Names, tags, schemas and files are t3's, unchanged but where listed here, so
the wire is the same: a client of t3's speaks to a host built on this package.
t3's names stay until 42.51 (CON-219).

- **From `contracts`, whole:** `assistantCitations.ts`, `baseSchemas.ts`,
  `chatAttachment.ts`, `checkpointDiff.ts`, `composerContext.ts`, `mcpApps.ts`,
  `modelSelection.ts`, `orchestrationDispatch.ts`, `orchestrationProject.ts`,
  `orchestrationV2.ts`, `orchestrationV2IdTable.ts`, `threadPullRequest.ts`,
  `threadSearch.ts`, `threadTags.ts`, `threadTitle.ts`.
- **From `contracts`, the part the wire names:** `agentFeedback.ts`, `auth.ts`,
  `environment.ts`, `guestShare.ts`, `issue.ts`, `model.ts`, `project.ts`,
  `providerInstance.ts`, `providerPolicy.ts`, `providerRuntime.ts`,
  `pullRequest.ts`, `sourceControl.ts` and `rpc.ts`. Each keeps its name, and
  holds the declarations the thread's modules reach and nothing else (a
  provider instance's id, a model selection, the runtime and approval modes,
  token usage, a pull request's state, the auth scopes the RPC error names);
  the rest of the file stays in `contracts`, which imports what moved from
  here. Two private constants are in both (`AuthReviewWriteScope`,
  `TrimmedNonEmptyStringSchema`), so neither side exports a name t3 kept
  private. `rpc.ts` holds the thread's part of t3's `WsRpcGroup`;
  `contracts`' `WsRpcGroup` merges `WsThreadRpcGroup` into the rest, so the
  methods, their schemas and their middleware are t3's.
- **From `shared`, whole:** `mcpApp.ts`, `socketFrameParts.ts`,
  `orchestrationV2BoundedSnapshot.ts`, `orchestrationV2DedupedBodies.ts`,
  `orchestrationV2ThreadError.ts`, `orchestrationV2ManualContinuation.ts`,
  `orchestrationV2Timeline.ts`.
- **Their tests** came with them. `mcpApp.test.ts`'s cases for `shared`'s
  `toolOutput.ts` (`mcpAppFromToolItem`) stayed in `shared`, as
  `toolOutput.mcpApp.test.ts`.
- **Changed:** `RpcScopeAuthorization`'s key is
  `@consola/conversation/rpc/RpcScopeAuthorization` (t3's was
  `t3/contracts/RpcScopeAuthorization`). A middleware's key names it in the
  Effect context and never travels, so the wire is unchanged.

The harness parts of `contracts` (each harness's settings, the provider and
instance shapes, usage limits) went to `@consola/harness-core` in 42.3
(CON-171, `packages/harness-core/AGENTS.md`), which imports this package; this
package never imports it. What is left of `contracts` and `shared` after the
port is 42.54's (CON-222).

## How it is imported

- `@consola/conversation`: `src/index.ts`, every file from `contracts`, under
  the names `@t3tools/contracts` exported them (`orchestrationV2IdTable.ts`
  stays internal, as in t3).
- `@consola/conversation/<helper>`: each file from `shared`, an entry point of
  its own, as `@t3tools/shared/<helper>` was (`package.json` `exports`).

Everything that speaks the wire imports it: `@consola/host`, the copied t3
packages and lifted server under `vendor/t3code` (the orchestration and the
providers), `@consola/agent-ui`'s copy of t3's chat,
`@consola/cloud-session-e2e`'s test, `@consola/harness-core`, and
`@consola/harness-testing` (the replay transcript's shapes, which its reader
decodes). Later, the envelope of an ended session's record (42.4, CON-172,
which lands here) and `conversation-client` (42.24, CON-192).

## The rule

The package is a contract: it does no I/O and loads anywhere, a browser
included, as `factory-spec` does. `src/boundary.test.ts` enforces it from the
syntax tree:

- a source file imports only the modules of `effect` the wire uses
  (`EFFECT_MODULES`, fifteen today) and other source files in `src/`: no
  other package, no other module of `effect` (some do I/O themselves:
  `effect/http/FetchHttpClient` calls `fetch`), no `node:` builtin, no test
  code. Of a module that also holds members that reach the machine, only the
  members it is listed with: `effect/socket/Socket`'s `Socket` and `make`
  (never `layerWebSocketConstructorGlobal`, which calls `globalThis.WebSocket`)
  and `effect/DateTime`'s `toEpochMillis` (never `nowUnsafe`). A module or a
  member joins the list only once what it reaches is read, and the test fails
  on a listed one the wire no longer uses. `package.json` has one dependency,
  `effect`;
- it refers to no global that reaches the machine (`MACHINE_GLOBALS`): the
  process, the network, storage, `crypto`, `console`, `document`, `window`, the
  clock and the timers. Globals that do no I/O (`JSON`, `URL`, `TextEncoder`)
  are fine, and so is code in a string (`mcpApp.ts`'s bootstraps, which run in
  an app's frame);
- every Effect key it declares (a service, a reference, an RPC middleware)
  starts with `@consola/conversation/`, as effect-tsgo's `deterministicKeys`
  asks of a package;
- `src/index.ts` holds only `export … from`, and every entry point in
  `package.json` is a file under `src/`.

Tests may reach the machine and import the package's `devDependencies`, but no
file imports a workspace package or leaves `src/`.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests (`vite.config.ts`, the package's own) and `effect-tsgo`
(hoisted, `pnpm-workspace.yaml`) for types, over the vendored
`tsconfig.base.json`.

```bash
pnpm --filter @consola/conversation test        # vp test run
pnpm --filter @consola/conversation typecheck   # effect-tsgo tsrs --noEmit
```

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it. Biome, Oxlint and
CodeQL skip it, as they skip `vendor/`, until 42.52 (CON-220) brings the forks
under them (`biome.jsonc`, `oxlint.config.mts`, `.github/workflows/codeql.yml`).
