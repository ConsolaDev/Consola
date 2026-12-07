# AGENTS.md

This file guides coding agents working in `packages/logging`
(`@consola/logging`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude Code
reads it too. The root `AGENTS.md` ("Logging") says what the package is for.
Paths below are relative to `packages/logging`.

- **Relative imports name `.ts` files**, which `tsc` rewrites to `.js`
  (`rewriteRelativeImportExtensions`), so Node runs `src/instrument.ts` as it
  is. `instrument.test.ts` starts real processes with
  `--import src/instrument.ts`: one with no endpoint, which must load no SDK
  module, and one that exports to a local OTLP receiver.
- **`import-in-the-middle` is one copy.** The entry installs its in-thread
  hooks (`register-hooks.mjs`, over `module.registerHooks`; Node 26 deprecates
  `module.register`), and `@opentelemetry/instrumentation`, under `sdk-node`,
  adds its `Hook`s through its own import of the package. The two meet only in
  one copy, so `pnpm-workspace.yaml`'s override
  `@opentelemetry/instrumentation>import-in-the-middle` holds it to this
  package's pin. Move both together.
- **Spans are scrubbed in `onEnding`**, which `@opentelemetry/sdk-trace` marks
  experimental. `tracing.test.ts` reads the spans an in-memory exporter got.
- **Redact paths stop two levels deep.** A credential key deeper than that is
  replaced only when its value is a `secrets` value or has a URL, `Bearer` or
  `Basic` shape, so a call logs flat fields.
- **`err` says what failed and nothing it carries** (`safeError`): its class
  as `type`, the first line of its `message`, its `stack`'s frames, `code`, its
  chain of `cause`s and an `AggregateError`'s `errors`, each cut off past a
  few. No other property is logged, since an SDK's error can carry the request
  it sent or the response it got, headers and all; nor is a message's second
  line on, where a query's error lists the values it was given (Drizzle's
  `params:`). A driver's SQLSTATE stays, as its cause's `code`.
- **Every non-empty `secrets` value is scrubbed**, however short, as the
  runner's own scrub did before it moved here.
