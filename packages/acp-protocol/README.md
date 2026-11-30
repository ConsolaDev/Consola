# @consola/acp-protocol

An Effect client and agent for the [Agent Client Protocol](https://agentclientprotocol.com)
(ACP): JSON-RPC over an agent's stdio, which Grok, Kiro, FX, Antigravity and the agents of the
ACP registry speak. Its schemas are generated from the protocol's own schema releases.

Forked from t3code's `effect-acp`, at t3 `c1bc3845` (Linear CON-173, issue 42.5 of project 42,
"The t3 fork: Consola's own agent packages"). MIT, with t3's `LICENSE`. It imports only
`effect`.

## Entries

| Entry | Holds | Written |
|---|---|---|
| `./client` | `AcpClient`: starts or wraps an agent's process, sends its requests and answers the agent's | by hand |
| `./agent` | `AcpAgent`: the agent's side of the same connection (nothing outside this package imports it yet) | by hand |
| `./protocol` | The JSON-RPC framing both sides share, request ids, logging | by hand |
| `./rpc` | The RPC groups: which methods each side sends, v2 and v1 | by hand |
| `./compat` | The shapes importers use, narrowed from the generated v2 types | by hand |
| `./errors` | `AcpError` and its cases | by hand |
| `./schema` | The v2 schemas and the method maps, with the v1 names kept as aliases | generated (`src/_generated/schema.gen.ts`, `meta.gen.ts`) |
| `./schema-v1` | The v1 schemas, for agents that still speak v1 | generated (`src/_generated/schema-v1.gen.ts`) |

## Where the schemas come from

`scripts/generate.ts` reads two releases of
[agentclientprotocol/agent-client-protocol](https://github.com/agentclientprotocol/agent-client-protocol/releases),
named at its top:

- `V2_SCHEMA_RELEASE`, today `schema-v2.0.0-alpha.3`: `schema.unstable.json` gives
  `schema.gen.ts`, `meta.unstable.json` gives `meta.gen.ts`.
- `V1_SCHEMA_RELEASE`, today `schema-v1.21.0`: `schema.unstable.json` gives `schema-v1.gen.ts`.

A release is named by its tag, which only says where to look: its assets can be replaced. So
`RELEASE_ASSET_SHA256` records the sha256 of all four assets, as GitHub records each one (the
asset's `digest`), and the generator stops, naming the asset and both digests, when one it read
is not the one recorded. Each generated file names its release in its header. Nothing in
`src/_generated` is edited by hand: it is exactly what the generator writes, formatted by
`vp fmt`.

```bash
pnpm --filter @consola/acp-protocol generate         # download the releases, rewrite src/_generated
pnpm --filter @consola/acp-protocol generate:check   # generate into a temporary folder; fail unless it matches
```

Both download the four assets from GitHub (each tried three times), and fail, naming the
address, when one cannot be had. CI runs `generate:check` in this package's `package` job, so a
change to the generator or to `src/_generated` that does not match the releases fails there.

### What the generator changes on the way

Effect's JSON Schema importer (`@effect/openapi-generator`) does not read every construct ACP
uses, so the generator rewrites a few before handing the schema over, and throws on any it does
not recognise rather than guessing:

- `not: { anyOf: [...] }` on a forward-compatible variant (the "any other `type`" case) becomes a
  string pattern on its discriminator that excludes the known values.
- `unevaluatedProperties: true` becomes `additionalProperties: true`.
- A `oneOf` whose branches carry distinct discriminator values becomes an `anyOf`.
- `type: [X, "null"]` becomes `anyOf: [X, null]`.
- `allOf` and sibling `properties` are merged into each branch of a union (ACP's elicitation
  scopes), keeping a `$ref` when the sibling only annotates it.

And two options for Effect 4.1.6's generator: each definition is emitted once
(`includeSchemas`; registering each one as a root as well emits a second copy, `X1`), and an
object that declares properties but omits `additionalProperties` stays closed (`closeObjects`).

## Moving to the next release

1. Pick the releases from the
   [release list](https://github.com/agentclientprotocol/agent-client-protocol/releases): a
   `schema-v2.0.0-*` for v2 (still a prerelease) and, if v1 moved too, a `schema-v1.*`. Each
   has `schema.unstable.json` and `meta.unstable.json`.
2. Set `V2_SCHEMA_RELEASE` (and `V1_SCHEMA_RELEASE`) in `scripts/generate.ts`, and the release
   names in this README. Record the new release's assets in `RELEASE_ASSET_SHA256`, with the
   digests GitHub shows for them:
   `gh api repos/agentclientprotocol/agent-client-protocol/releases/tags/<tag> --jq '.assets[] | "\(.name) \(.digest)"'`.
3. Run `pnpm --filter @consola/acp-protocol generate`. If it throws on a construct it does not
   know (`Unsupported ACP schema …`), teach `normalizeSchemaKeywords` or `flattenCompositions`
   to rewrite it; never edit the output.
4. Read the diff with the protocol's changelog. New methods arrive in `meta.gen.ts`
   (`AGENT_METHODS`, `CLIENT_METHODS`); `rpc.ts` says which of them the client sends and
   answers, and `compat.ts` what importers see.
5. Check this package and everything that imports it:
   `pnpm --filter @consola/acp-protocol typecheck`, `… test`, then
   `pnpm --filter @consola/harness-acp typecheck` and `… test` (the shared ACP adapter, forked
   out of t3's `provider-acp`), the same for the four ACP harnesses on it
   (`@consola/harness-grok`, `harness-kiro`, `harness-fx` and `harness-acp-registry`) and
   `@consola/harness-antigravity` (Antigravity's harness, also on `harness-acp`).
6. Run `generate:check`, and commit the script, this README and `src/_generated` together.

## What changed from t3's copy

At the fork, regenerating from t3's own releases gave the same 265 v2 and 265 v1 schemas as
t3's copy, with these differences, all from the generator running on Effect 4.1.6 instead of
the 4.1.2 t3 last generated with:

- Every named schema carries an `identifier` annotation (t3's copy had it only on schemas
  another one referenced).
- Patterns compile with the `u` flag, as `new globalThis.RegExp(…, "u")`, and array types read
  `globalThis.ReadonlyArray`.
- v1's `CompactionCapabilities`, an object with no properties, reads as any object
  (`Record<string, Json>`) where t3's copy had `Record<string, never>`.
- The headers name the package and the release; t3 had pruned them by hand.

Its service keys and span names start with `@consola/acp-protocol/` (effect-tsgo's
`deterministicKeys` rule); its code is otherwise t3's, but for one change since the fork
(42.13, Linear CON-181), in `protocol.ts`: a write to the agent that fails ends the connection
with the agent's exit (`terminationError`, as `client.ts` gives it from the process) when that
comes within 250 ms on the live clock, the grace the end of the agent's stdout already had
(`exitedOr`), and with the write's own `AcpTransportError` only after it. An agent that dies
before it reads its first request (Antigravity's linux-arm64 runtime on a kernel with 16 KiB
pages) fails that write, and its exit and stderr were lost: the pending request failed with
"Failed to write an outgoing ACP message" (`protocol.test.ts`, "names the agent's exit when a
write fails…").

## Checks

`pnpm --filter @consola/acp-protocol typecheck` (effect-tsgo, a root devDependency, with t3's
Effect rules in the root's `tsconfig.base.json`, which `tsconfig.json` extends) and `… test`
(Vite+, `vite.config.ts`) run in `pnpm test`, `pnpm typecheck` and CI's `package` job. Since
42.52 (Linear CON-220), Biome, Oxlint and CodeQL read this package like Consola's own code, but
for `src/_generated`, which keeps its generator's formatting (`vp fmt`) so that
`generate:check` can compare it byte for byte.

Its `vite` is Vite+'s own build (`npm:@voidzero-dev/vite-plus-core`), as in t3 and in
`@consola/conversation-ui`, whose tests run in a browser. pnpm links Vitest's optional browser
provider once, for the first package that reaches it, and this one sorts before a package with
browser tests: on the workspace's Vite 7 it made pnpm link `@consola/agent-ui`'s Vitest (removed
in 42.55) with a provider built for another copy of Vitest, and `agent-ui`'s browser tests lost
`expect.element`. Keep this package's `vite` the same as the browser-tested packages'.
