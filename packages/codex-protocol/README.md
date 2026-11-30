# @consola/codex-protocol

An Effect client for Codex's app-server protocol: the JSON-RPC that `codex app-server` speaks
over stdio, which Consola's Codex harness drives. Its schemas are generated from the protocol's
own schema, at a Codex release.

Forked from t3code's `effect-codex-app-server`, at t3 `c1bc3845` (Linear CON-173, issue 42.5 of
project 42, "The t3 fork: Consola's own agent packages"). MIT, with t3's `LICENSE`. It imports
only `effect` (and `node:util`).

## Entries

| Entry | Holds | Written |
|---|---|---|
| `./client` | `CodexAppServerClient`: wraps a `codex app-server` process, sends its requests and answers the server's | by hand |
| `./protocol` | The JSON-RPC framing, request ids, logging | by hand |
| `./errors` | The client's errors | by hand |
| `./replay` | A stand-in app-server that plays back a recorded transcript, for tests only (`@consola/harness-codex`'s replay kit and the orchestration's Codex replays use it). `@consola/host` imports nothing of this package, its tests included: its boundary test refuses every entry | by hand |
| `./schema` | Every schema, the method maps and the namespaces (`v1`, `v2`, …) | generated (`src/_generated/*.gen.ts`), plus one constant |
| `./rpc` | The method maps alone | generated (`src/_generated/meta.gen.ts`) |

## Where the schemas come from

`scripts/generate.ts` reads [openai/codex](https://github.com/openai/codex) at one release,
named at its top:

- `CODEX_RELEASE`, today `rust-v0.159.0`, and `UPSTREAM_REF`, the commit its tag names
  (`687a119f0fcaace47e1f1abcc77cec6c813fd6da`). The files are read at the commit, which cannot
  move, and the generator fails if the tag no longer names it.
- The JSON schemas under `codex-rs/app-server-protocol/schema/json/` (the root, `v1/` and
  `v2/`): what `codex app-server generate-json-schema` writes, committed in Codex's repository.
- The TypeScript unions `ClientRequest.ts`, `ClientNotification.ts`, `ServerRequest.ts` and
  `ServerNotification.ts` under `schema/typescript/`, for the method names and their params.

Each generated file names the release and the commit in its header. Nothing in
`src/_generated` is edited by hand: it is exactly what the generator writes, formatted by
`vp fmt`.

```bash
pnpm --filter @consola/codex-protocol generate         # read the release, rewrite src/_generated
pnpm --filter @consola/codex-protocol generate:check   # generate into a temporary folder; fail unless it matches
```

Both need the network: four GitHub API calls (the tag and three folder listings) and a few
hundred raw file downloads, each tried three times; one that cannot be had fails the run,
naming its address. Unauthenticated, the API allows 60 calls an hour; set `GITHUB_TOKEN` to
lift that (it is sent to `api.github.com` only). CI runs `generate:check` in this package's
`package` job, with the run's own token, so a change to the generator or to `src/_generated`
that does not match the release fails there.

`pnpm --filter @consola/codex-protocol probe` starts a real `codex app-server` (`CODEX_BIN`, or
`codex` on the PATH, signed in as you are) and asks it `initialize`, `account/read` and
`skills/list`, logging every frame: a quick way to see what a release really sends.

### What the generator changes on the way

Codex's published schema is not everything its app-server sends, and Effect's JSON Schema
importer (`@effect/openapi-generator`) reads some of it differently from Codex. So the
generator, all in `scripts/generate.ts`:

- adds requests the published schema leaves out (`ManualClientRequests`:
  `thread/settings/update`) and their schemas (`ManualSchemas`), used only when the release
  lacks a schema of that name;
- reads three definitions more loosely than the schema (`DefinitionOverrides`): `PlanType` and
  `HookEventName` as any string, `MessagePhase` with `partial_answer`, so a value newer than
  the release does not fail the whole message;
- opens `CodexErrorInfo`'s string cases to any string (`OpenStringEnumDefinitions`), so an
  unlisted error code does not leave a failed turn running;
- lets an `imageGeneration` item carry `fileId` without `result` (`acceptImageFileIds`);
- closes every object that declares properties, and folds shared fields into each branch of
  a union of objects (`adaptSchemaForEffect`); turns `type: [X, "null"]` into a union with
  null and drops `default: null`;
- maps a few methods to response types whose names do not follow from the method
  (`resolveResponseTypeName`).

And one option for Effect 4.1.6's generator: each definition is emitted once
(`includeSchemas`; registering each one as a root as well emits a second copy, `X1`).

`src/schema.ts` adds one constant by hand, `MAX_THREAD_GOAL_OBJECTIVE_CHARS`, which the
schema does not carry.

## Moving to the next release

1. Pick a release from the [release list](https://github.com/openai/codex/releases): a
   `rust-v0.X.Y` tag, not an alpha. Find the commit it names:
   `gh api repos/openai/codex/commits/rust-v0.X.Y --jq .sha`.
2. Set `CODEX_RELEASE` and `UPSTREAM_REF` in `scripts/generate.ts`, and both in this README.
3. Run `pnpm --filter @consola/codex-protocol generate`. If it fails with `Unable to resolve
   schema type name`, a method's response does not follow the naming rule: add it to
   `resolveResponseTypeName`'s overrides. Never edit the output.
4. Read the diff with Codex's release notes. Drop a `ManualClientRequests`, `ManualSchemas`
   or `DefinitionOverrides` entry the release now covers itself.
5. Check this package and everything that imports it:
   `pnpm --filter @consola/codex-protocol typecheck`, `… test`, then the same for
   `@consola/harness-codex` (the Codex adapter and its tests) and `@consola/orchestration` (its
   24 replay transcripts of Codex, recorded from `codex` 0.156 and 0.157), and
   `pnpm --filter @consola/host test`. A release that changes what Codex sends may need its
   transcripts recorded again.
6. Run `generate:check`, and commit the script, this README and `src/_generated` together.

## What changed from t3's copy

At the fork, regenerating from the release t3 pinned gave the same 2,330 schemas as t3's copy,
with these differences, all from the generator running on Effect 4.1.6 instead of the earlier
4.1 release t3 last generated with:

- Every named schema carries an `identifier` annotation (t3's copy had it only on schemas
  another one referenced).
- Array types read `globalThis.ReadonlyArray`.
- The headers name the package, the release and the commit; t3 had pruned them by hand, and
  named only the commit.

The schemas come out in another order, so the diff is large; compared schema by schema, those
are the only changes. Its service keys and span names start with `@consola/codex-protocol/`
(effect-tsgo's `deterministicKeys` rule); its code is otherwise t3's.

## Checks

`pnpm --filter @consola/codex-protocol typecheck` (effect-tsgo, a root devDependency, with
t3's Effect rules in the root's `tsconfig.base.json`, which `tsconfig.json` extends) and
`… test` (Vite+, `vite.config.ts`) run in `pnpm test`, `pnpm typecheck` and CI's `package` job. Since 42.52 (Linear CON-220), Biome, Oxlint and CodeQL read this
package like Consola's own code, but for `src/_generated`, which keeps its generator's
formatting (`vp fmt`) so that `generate:check` can compare it byte for byte.

Its `vite` is Vite+'s own build (`npm:@voidzero-dev/vite-plus-core`), as in t3, in
`@consola/conversation-ui` and in `@consola/acp-protocol`, whose README says why: a package that
sorts before one with browser tests, on the workspace's Vite 7, made pnpm link that one's Vitest
(`@consola/agent-ui`'s, removed in 42.55) with a browser provider built for another copy of
Vitest.
