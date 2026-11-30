# AGENTS.md

This file guides coding agents working in `packages/harness-testing`
(`@consola/harness-testing`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`.
Paths below are relative to `packages/harness-testing`.

## What it is

What harness tests run against: replays of recorded provider transcripts, fake
CLIs, a provider host for tests, and two fixture helpers. It is t3code's
`provider-testing`, forked out of the last copy of t3 (`vendor/t3code/UPSTREAM.md`,
"Forked out of this folder") by 42.6 (Linear CON-174) of project 42 ("The t3 fork"). It comes first
among the harnesses, so each later fork (`harness-acp`, 42.7, and the harnesses
after it, CON-175 to CON-181) points its tests at it.

It is for tests only. No package lists it outside `devDependencies`, and
nothing that ships imports it (below).

It is MIT, with t3's `LICENSE` (t3's notice, verbatim): it is t3's code (root
`AGENTS.md`, "Licensing").

## What it holds

Each file is an entry point of its own (`@consola/harness-testing/<file>`); the
package has no root.

- `replayTranscript`: reads a recorded transcript, an NDJSON file of
  `@consola/conversation`'s `ProviderReplayNdjsonRecord`s
  (`readProviderReplayTranscript`, `decodeProviderReplayNdjson`, with its
  tagged parse errors), and puts a checkout's folder where a transcript says
  `<workspace>` (`materializeReplayTranscriptWorkspace`).
- `replayGate`: labelled gates a replay stops at until a test releases them
  (`makeProviderReplayGate`), and the record of when a turn's finish was armed,
  for the test clock.
- `replayWorkspace`: a git checkout of a fixture's files in a temporary folder,
  for the scope (`checkpointWorkspace`) or until removed
  (`makeCheckpointWorkspace`). Its git keeps to its own repository whatever
  `GIT_DIR` or `GIT_INDEX_FILE` the test run inherited (`gitRepositoryEnv.ts`, a
  copy of `shared`'s), and leaves no background maintenance running.
- `fakeCli`: writes a fake CLI, a POSIX launcher (or a Windows `.cmd`) that runs
  a Node script of the test's (`writeFakeCli`), with its environment in a JSON
  file beside it, and a script that checks its arguments and runs another
  (`execScriptSource`). A fake runs only what the test wrote: nothing here
  finds or starts a real agent CLI.
- `TestProviderHost`: harness-core's `ProviderHost` for a test (`layer`), with
  its folders in a temporary directory, credentials in memory, and settings a
  test sets (`TestProviderHostSettings`). The settings are harness-core's
  `ProviderHostSettings`, `DEFAULT_PROVIDER_HOST_SETTINGS` unless the test
  hands others; `contracts`' `ServerSettings` satisfies them, so a test may
  still hand those.
- `gitRepositoryEnv`: `unsetInheritedGitRepositoryEnv`, the `GIT_DIR`,
  `GIT_INDEX_FILE` and other repository selectors a test run inherited (from
  `git bisect run`, `git rebase --exec` or a hook), as a child's environment
  that unsets them, so a fixture's git works on its own repository.
- `symlinks`: `symlinksSupported`, whether this machine can make a symlink
  (Windows needs Developer Mode or elevation), probed once as the module
  loads, for a test to skip its symlink fixtures.

The last two are copies of `shared`'s `testing/gitRepositoryEnv.ts` and
`testing/symlinks.ts`, which stay in `shared` while the copy still reads them:
`gitRepositoryEnv` through the setup file t3's root test config runs
(`shared/src/testing/gitEnv.ts`), `symlinks` in vendored tests (Codex's
`CodexHomeLayout.test.ts`, `ssh`'s and `source-control-github`'s). A forked
package's tests take them from
here, never from `shared`, and never make another copy: a fork that brings such
a test points its import at `@consola/harness-testing/symlinks` or
`@consola/harness-testing/gitRepositoryEnv`, as Cursor's `adapter.test.ts` and
`skills.test.ts` do (`symlinks`), and Muse's and Cursor's setup files
(`gitEnv.ts`, `gitRepositoryEnv`), since 42.10. (harness-core keeps its own copies
in `src/testing/`: it cannot import this package, which imports it.)

Who uses it: the provider packages' tests and the lifted server's test kits and
tests under `vendor/t3code` (which move with each harness as it forks), the
tests of `harness-muse` and `harness-cursor` (42.10, on `TestProviderHost`,
Muse's on `fakeCli` too), and `@consola/host`'s `src/testing/replay.ts`
(`checkpointWorkspace`). Later harnesses' tests run on it: the ACP harnesses
(42.8: `harness-grok`, `harness-kiro`, `harness-fx` and `harness-acp-registry`)
on `TestProviderHost` and `fakeCli` (`harness-acp`, 42.7, their shared adapter,
reads only `gitRepositoryEnv`, in its test setup: its tests build what else
they need, as `provider-acp`'s did), `harness-opencode`, `harness-pi` (42.9) on
`TestProviderHost`, and
`harness-claude` and `harness-codex` (42.11, 42.12) on the replay files, through
their replay fixtures and test kits.

## Where each file came from

Every file of `provider-testing`, moved whole (`git mv`, its history follows),
with these changes:

- Every Effect key starts with `@consola/harness-testing/` (t3's was
  `@t3tools/provider-testing/TestProviderHost/TestProviderHostSettings`).
- `TestProviderHost` takes harness-core's `ProviderHostSettings`, where it took
  `contracts`' `ServerSettings`, so the package imports no `contracts`.
- `replayWorkspace.ts` reads `src/gitRepositoryEnv.ts`, a copy of `shared`'s
  `testing/gitRepositoryEnv.ts`, so it imports no `shared`.
- **New entry points:** `gitRepositoryEnv` and `symlinks` (`src/symlinks.ts`, a
  copy of `shared`'s `testing/symlinks.ts`), for the harnesses' forked tests.
- **New:** `src/testing/`, copies of the setup files t3's root test config ran
  for the package (`longTempDir.ts`, `providerEnv.ts`, `gitEnv.ts`), as
  harness-core has; `vite.config.ts`, `tsconfig.json` and
  `tsconfig.effect.json` (below); `src/boundary.test.ts` (below).

42.51 (CON-219) gave t3's names in it Consola's: identifiers, messages and
temporary folders' prefixes (`consola-provider-host-`). What keeps t3's name
keeps it for a reason (root `AGENTS.md`, "Vendored t3code"): above all the MCP
server t3's adapters give an agent (`t3-code`) and its tools (`t3_thread_send`,
…), which models are taught and records hold.

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- no file, tests included, imports another workspace package than
  `@consola/harness-core` and `@consola/conversation` (the wire, which names the
  replay transcript's shapes and which harness-core imports itself), each by
  its name or an entry point, never a path inside it; nothing outside `src/`;
  no SDK;
- a source file (outside `src/testing/`, not a test) imports only those two,
  `effect`, `@effect/platform-node`, Node's builtins by their `node:` names and
  its own source files, never test code;
- every Effect key it declares starts with `@consola/harness-testing/`;
- `package.json` is private and MIT, depends on those four packages alone, and
  exports only source files that exist, each under its own name, with no root.

Tests and `src/testing/` may also import the package's `devDependencies`.

**It stays in tests.** That is checked across the workspace, in CI's `lint`
job, which runs on every pull request: `.github/scripts/check-test-only-packages.mjs`
fails when any workspace package (Consola's or a copied one) lists it in
`dependencies`, `optionalDependencies`, `peerDependencies` or a bundled list,
whether by its name, under an alias (`"kit": "npm:@consola/harness-testing@*"`,
`workspace:@consola/harness-testing@*`) or by a path to its folder (`link:`,
`file:`, `portal:`, `workspace:../harness-testing`). Where inside a package it may be imported is that package's boundary test's to
say: `@consola/host`'s lets its `testing` ring and its tests name it, and no
other ring.

## Toolchain and checks

The fork keeps t3's toolchain: Effect 4 (`effect` from the workspace catalog),
Vite+ for tests and `effect-tsgo` for types, over the vendored
`tsconfig.base.json`, as harness-core does:

- `vite.config.ts`: t3's test settings (a node environment, 60 s timeouts, the
  timers it fakes, no retries) and its setup files, from `src/testing/`;
- `tsconfig.json` extends `tsconfig.effect.json`, a copy of t3's Effect
  language service rules, whose overrides match paths from the file that
  declares them. t3's named `packages/provider-testing/**/*` among the test
  kits (`effectFnOpportunity` off); the copy names `src/**/*` there, since the
  whole package is one.

```bash
pnpm --filter @consola/harness-testing test        # vp test run
pnpm --filter @consola/harness-testing typecheck   # effect-tsgo tsrs --noEmit
```

It is not under `vendor/`, so CI checks it in the per-package matrix
(`.github/scripts/ci-scope.mjs`), and `pnpm test` runs it; a change to it
affects every vendored package whose tests import it, so CI's `vendor` job runs
too. Since 42.52 (CON-220), Biome, Oxlint and CodeQL read it like Consola's own
code (`biome.jsonc`, `oxlint.config.mts`, `.github/workflows/codeql.yml`); the
rules t3's code has a backlog of warn in the forks alone, each with its Linear
issue beside it (`oxlint.config.mts`, `FORKS`).
