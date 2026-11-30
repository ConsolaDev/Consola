# format-forks

42.52 ([CON-220](https://linear.app/consola/issue/CON-220)) put the packages forked out of
t3code (`FORKS` in `oxlint.config.mts`: the protocol clients, `conversation`,
`conversation-client`, every `harness-*` and `orchestration`) under Biome and Oxlint. It
reformatted every fork file (single quotes, width 100) and ran Oxlint's own fixes for a few
rules over them, so a branch cut before it conflicts in almost every fork file it touched.
`format-forks.mjs` brings that branch's fork code to the same form.

```bash
node tools/format-forks/format-forks.mjs [--type-aware] [packages/<fork> ...]
```

With no folder it runs over every fork. In order: Biome's formatting, Oxlint's fixes for the
rules in `MECHANICAL_RULES` (and, with `--type-aware`, its fix for `TYPE_AWARE_RULES`, which
drops a type assertion the types already say; it reads the workspace packages' `dist/` types,
so run `pnpm run lint:oxlint` once first, which builds them), then the `import type`
statements of one module joined into one, and Biome's formatting again. What Oxlint prints
as it fixes may be cleared already; `pnpm run lint` afterwards says what is left. Over code
already in that form it changes nothing.

## Merging a branch cut before CON-220

1. `git merge` the branch that holds CON-220. In each conflicting hunk of a fork file, take
   your side: it holds your change, in the old formatting.
2. **Put back the Mac test fixes.** CON-220 also changed four of t3's test files so they pass
   on macOS (commit `f56c409d`): `packages/harness-core/src/server/shell.test.ts`,
   `packages/harness-core/src/server/Net.test.ts`,
   `packages/harness-claude/src/server/ClaudeSkills.test.ts` and
   `packages/harness-fx/src/server/skills.test.ts`. Taking your side of a hunk there silently
   reverts that fix, and only a Mac notices: CI runs them on Linux. For each of those files
   your branch touched, read `git show f56c409d -- <file>` and re-apply the fix.
3. Run `format-forks.mjs` on the forks your branch touched (or on all of them).
4. Run `pnpm run lint`. What it still reports, no fix can clear: fix it by hand, as CON-220
   did, or give the line a disable comment that names the rule and why
   (`// oxlint-disable-next-line <rule> -- <why>`,
   `// biome-ignore lint/<group>/<rule>: <why>`). Two traps:
   - Biome and Oxlint take `Effect.map` for `Array#map`, so a body that returns nothing is
     reported. Rewriting it as `Effect.flatMap` with `Effect.sync` puts a step between the
     effect before it and the body, where an interrupt or a yield can come. That is harmless
     when the body only records what a read returned, and wrong when it registers what the
     effect before it started (a forked fiber, an acquired resource): keep that one inline,
     with a disable comment (`packages/harness-cursor/src/server/CursorUsageAccounts.ts`).
   - A rule that is a backlog in the forks only warns there (`oxlint.config.mts`, the
     override on `FORKS`); CI runs both linters at error level, so leave those warnings.
5. Run the tests and typecheck of each fork you touched.

New fork code is written in the form these tools leave, so later branches need none of this.
