# AGENTS.md

This file guides coding agents working in `packages/logging`
(`@consola/logging`). `CLAUDE.md` imports it with `@AGENTS.md`, so Claude Code
reads it too. Paths below are relative to `packages/logging`.

## What it is for

The cloud services (cloud-api, the session gateway, the relay and the runner)
log through `packages/logging` (`@consola/logging`): one JSON line per event,
written by pino, on stdout (the runner's on stderr, since its stdout stays
empty). Each service makes one logger with `createLog` in
its composition ring, naming itself and, where it holds secrets, a function
that returns them (`secrets`, read for every line, so a set that changes, such
as the runner's session secrets, counts). Its cores keep their own `Log` port,
which that logger fills, and never import pino. A line carries its level
(`LOG_LEVEL`, `info` when unset), time, service and message, the request's id
inside `inRequest` (`requestIdFrom` keeps a caller's `x-request-id` when it is
a plain token, else makes one), and the active span's `trace_id` and
`span_id`. A failure's cause is logged as `err`: its class, the first line of
its message, its code and its stack's frames, and its chain of causes; never
its other properties or the rest of its message (an SDK's error can carry the
request it sent, headers and all, and a query's error the values it was
given).

No line names a secret, and two layers in the package hold that, each tested:
redact paths (`REDACT_PATHS`) replace credential keys (`authorization`,
`cookie`, `headers`, `token`, `secret`, `password`, `apiKey`, `pass`,
`grant`…) at the top level and one and two levels deep, and a scrub over each
written line replaces every `secrets` value (raw, URL-encoded and
JSON-escaped), a URL's query string, a credential query parameter on a bare
path, URL user info, a `Bearer` or `Basic` credential, and a credential of a
shape Consola handles, by its literal prefix, which no `secrets` need hold
(a JWT, GitHub's tokens, Anthropic's and OpenAI's keys, Slack's tokens and
E2B's keys: a runtime error can quote one before any logger holds it). So a
cause is never dropped for what it might hold. Pass ids, kinds and counts as fields, never a
header, a body, a token or a URL. A test reads what was logged with
`@consola/logging/testing`'s `memoryLog`, which runs the same redaction and
scrub.

Tracing is OpenTelemetry, loaded before the service with
`node --import @consola/logging/instrument` (each app's `start`, the runner's
`start` and its dev start in `tools/dev-runner.mjs`). It starts only when
`OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) is set
and `OTEL_SDK_DISABLED` is not `true`; otherwise it loads no SDK module. It
traces incoming and outgoing HTTP (`http`, and `undici`, which `fetch` runs
on; never `/healthz` or `/api/health`), exported over OTLP HTTP as
`OTEL_SERVICE_NAME`, else the package's name without `@consola/`. Every span is
scrubbed as it ends, before it is exported: no query string, URL user info,
header, parameter or `secrets` value, and no command line in its resource. A
service that stops with `process.exit` (the gateway, the relay, the runner)
awaits `flushTelemetry()` first, inside its forced-exit bound: `process.exit`
emits no `beforeExit`, so the last batch would be dropped, and the flush
takes 1.5 s at most. With `OTEL_LOG_LEVEL` set, the SDK's own diagnostics are
JSON lines on stderr (`<service>-tracing`), scrubbed of every value of
`OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_EXPORTER_OTLP_TRACES_HEADERS`, never
the console's unscrubbed lines on stdout.

## Traps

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
- **A credential of a known shape is scrubbed with no `secrets`**
  (`TOKEN_SHAPES` in `scrub.ts`): a JWT (passes, grants), GitHub's tokens
  (`ghp_`, `gho_`, `ghu_`, `ghs_` with a stateless token's dots, `ghr_`,
  `github_pat_`), Anthropic's `sk-ant-`, an OpenAI `sk-` of 32 characters or
  more, Slack's `xox[abpors]-` and E2B's `e2b_`. A runtime error quotes one in
  its first line (V8's `JSON.parse` the start of its input, undici's
  `Headers.append` the whole value) before any logger holds it. Each shape
  starts with a literal prefix, and a match starts only where a run of token
  characters does (or after a JSON escape such as `\n`), so a run of prefixes
  is read once: without that lookbehind, half a mebibyte of `eyJ` took about
  45 s, and `log.test.ts` times it. A new shape keeps a literal prefix, a
  case per form it takes and a case of the words it must leave alone.
- **`flushTelemetry` before `process.exit`.** The instrument entry leaves its
  SDK's shutdown on the process (`TELEMETRY_SHUTDOWN`, a `Symbol.for` key in
  `telemetry.ts`), since `--import` loads it apart from the service, and
  shuts down on `beforeExit` too, which `process.exit` never emits. A service
  that stops with `process.exit` awaits `flushTelemetry()` first: it resolves
  at once when tracing is off, else once the last batch is sent, within
  1.5 s. `instrument.test.ts` ends a real process with `process.exit` right
  after a span, and its receiver gets the span.
- **The SDK's diagnostics are the log's lines.** With `OTEL_LOG_LEVEL` set,
  NodeSDK would install `DiagConsoleLogger`, unscrubbed and on stdout for its
  debug lines. `startTracing` installs a diag logger of its own first, a
  `createLog` logger on stderr (`<service>-tracing`) whose `secrets` are every
  value of `OTEL_EXPORTER_OTLP_HEADERS` and
  `OTEL_EXPORTER_OTLP_TRACES_HEADERS`, as written and decoded, and builds the
  SDK with the variable out of sight (`withoutLogLevel`), since its
  constructor's own registration line would already reach stdout.
