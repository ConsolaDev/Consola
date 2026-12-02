# AGENTS.md

This file guides coding agents working in `packages/runner` (`@consola/runner`).
`CLAUDE.md` imports it with `@AGENTS.md`, so Claude Code reads it too. The
repository's guide is the root `AGENTS.md`. Paths below are relative to
`packages/runner`.

## What it is

A workspace's runner, `consola-runner`: it dials its cell, the cloud app
(`apps/cloud-api/AGENTS.md`, "The runner's socket"), and runs each session the
cell asks for in a sandbox of its own, through `@consola/sandbox`, where the
template's start script clones the repository and runs the session's host,
`consola-host session` (`@consola/host`, `packages/host/AGENTS.md`). It relays
what each session's host prints to the cell, copies each session's record out
to it ("Copying a session's record out", below), and stops every sandbox it
started. It runs no conversation itself.

It was a role of the host (`consola-host runner`) until the plan split it out
(Linear: "Agent UI · Plan: Agent packages after the t3 fork", "Splitting the
host", https://linear.app/consola/document/agent-ui-plan-agent-packages-after-the-t3-fork-a21c90624a08;
CON-184). The three programs ship apart: the runner deploys to Consola's
servers (where is CON-31), the session host ships inside the E2B template
(`packages/host/sandbox-template/`), and the machine host with the desktop app.
The messages are `@consola/runner-protocol`'s; read its `AGENTS.md` first.

## It loads no agent code

The runner holds the most secrets of the three (its own secret, the E2B key,
the git token and every harness's API key), so it loads nothing it does not
need: no t3 code, no agent SDK, no orchestration, harness or conversation
package, and no host.

- **Its packages.** `package.json`'s `dependencies` are exactly
  `@consola/runner-protocol`, `@consola/sandbox`, `effect`,
  `@effect/platform-node` and `ws`, and no field names agent code
  (`boundary.test.ts`, "the package").
- **Its imports.** No file, tests included, imports t3's packages or its
  server (`@t3tools/*`, `t3`), the Claude Agent SDK or the Cursor SDK, t3's
  protocol clients (`effect-acp`, `effect-codex-app-server`, and their forks
  `@consola/acp-protocol` and `@consola/codex-protocol`),
  `@consola/orchestration`, a `@consola/harness-*`
  package or a `@consola/conversation*` package (`isAgentCode`). Only a test may name `@consola/host`, by path into its
  testing ring; none does today.
- **What it loads.** `bin.test.ts` starts the real bin, on E2B, with
  `testing/recordModules.ts` preloaded (`node --import`, Node's
  `registerHooks`, which sees `import` and `require` alike) and finds none of
  that among the modules it loaded (`AGENT_CODE`), while the runner's own
  files, the protocol, the sandbox interface and `ws` are there.
- **The host's bundle holds none of it.** `@consola/host`'s `bundle.test.ts`
  finds no file of this package, of `@consola/sandbox` or of E2B's SDK among
  the bundle's inputs: none of the runner's code reaches a sandbox the agent
  controls.

## The rings

Imports point inward only; `src/boundary.test.ts` fails on any that does not.

- `src/core/` holds the pure decisions (`runnerDecisions.ts`): what it offers,
  what each line a sandbox prints and each way a sandbox ends tell the cell,
  what a sandbox is given, what is kept out of what the cell hears, and when
  to dial the cell again; and how each session's record is copied out
  (`recordCopies.ts`, handed the time). No `node:` builtin, no `effect/process`,
  `@effect/platform-node` or `ws`, and no global that touches the machine
  (`process`, `fetch`, `WebSocket`, timers). It may name
  `@consola/runner-protocol`.
- `src/adapters/` is what touches the outside: the sandboxes
  (`sandboxSessions.ts`), the socket to the cell (`cellSocket.ts`) and the
  records' copies, with their clock (`recordCopies.ts`). It may import
  `core/`, `@consola/runner-protocol` and `@consola/sandbox`.
- `src/main.ts` is the bin: it listens for SIGTERM and SIGINT, then imports
  `bin.ts` and calls its `main` (a signal that comes while it loads ends it
  with exit 0). It takes its own listeners off only once `main` has put the
  program's on: the runner loads without the event loop turning, so a signal
  that came meanwhile is still waiting, and Node drops a waiting signal when
  the last listener of it goes (`bin.test.ts`, a SIGTERM 400 ms after the
  spawn). It imports no package and nothing else.
- `src/bin.ts` is the only wiring: it parses the command line and the
  environment, and hands the adapters a sandbox provider. It alone names
  `@consola/sandbox/e2b`, and loads it only when production's provider is
  made, with a dynamic `import()`, so a runner on another provider (the tests'
  local sandboxes) never loads E2B's SDK (`boundary.test.ts`).
- `src/testing/` is what tests share: `localProvider.ts` (a `SandboxProvider`
  whose sandboxes are a temporary folder and a process of a session host, its
  ports `http://127.0.0.1:<port>`), `localRunner.ts` (the runner command over
  it), `standInHost.ts` (the session host a local sandbox runs unless a test
  names another: it prints `ready`, answers every request and runs no agent;
  with `--record` it prints a record too, `standInRecord.ts`'s: a short
  thread's stored events in the wire's JSON, spelled out since the runner
  imports no conversation package, so a client can read them; with
  `--record-thread <id>` one whose head names another thread, as an agent
  could) and `recordModules.ts` (above). No other ring reaches it, so only `*.test.ts`
  files and a test's `node` use it; it may reach `bin.ts` to run its command.

  `@consola/cloud-session-e2e`'s test (`packages/cloud-session-e2e`, a cloud
  session end to end against the built cloud app) uses it too, by path: it
  imports `localProvider.ts` (`RUNNER_SECRET_VARIABLES`, which it re-exports
  from `core/runnerDecisions.ts`, so no secret of the developer's shell reaches
  the runner, and `STAND_IN_HOST`) and `standInRecord.ts`, and spawns
  `localRunner.ts` with node (`--cell-url
  ws://127.0.0.1:<port>/api/runner --runner-id …`) with
  `CONSOLA_TEST_SESSION_HOST` naming `@consola/host`'s
  `src/testing/replaySession.ts` and its fixture, so its sandboxes run the real
  host over a replayed Claude, or, for its record's case, the stand-in with
  `--record`, whose record it reads back through `@consola/conversation-client`
  as a page does. Run
  `pnpm exec turbo run test --filter=@consola/cloud-session-e2e` after changing
  any of these, or the runner command.

To add a ring, add a row to `LAYERS` and a case to the table in
`boundary.test.ts`. Test files are exempt from the layer rules, never from
the agent-code rule. `scripts/`, outside `src/` and the rings, holds
`agent-run-smoke.ts` ("An agent run's sandbox", below).

The tooling is the host's: Effect 4, Vite+ (`vp test run`) and `effect-tsgo`
(a root devDependency), whose configuration `tsconfig.json` takes from the
root's `tsconfig.base.json`, as the host and `@consola/cloud-session-e2e` do
(the end-to-end test checks the runner's testing files under its own), and its
`effect`, `@effect/platform-node`, `@types/node` and `vite-plus` versions are
the `catalog:` entries in `pnpm-workspace.yaml`, at t3's values when its
packages were forked. That is configuration only: no file imports t3's code.

## The command

```
consola-runner --cell-url <wss://…/api/runner, or ws: to loopback> --runner-id <id>
  [--idle-minutes <n, default 10; the session hosts'>] [--max-session-minutes <n, default 480>]
```

`src/main.ts` is the package's `consola-runner` bin, run by Node 26 straight
from source (type stripping; no build step). It takes no command word: the
host's `runner` is gone, and a leftover one is an unexpected argument. Keep
`--runner-id` the same across restarts: the cell seals the records a runner
left unsealed only for that runner's id ("Copying a session's record out",
"Known limits").

- **Environment.** `CONSOLA_RUNNER_SECRET` (sent only in the socket's upgrade,
  as `Authorization: Bearer`; printable characters with no space),
  `CONSOLA_RUNNER_REPOSITORIES` (the repositories it offers, `owner/name`,
  comma-separated), `GIT_TOKEN` (optional, for the clone), and the API keys,
  each offering its harness (`harnessesFromEnv`): `ANTHROPIC_API_KEY` claude,
  `OPENAI_API_KEY` codex, and `E2B_API_KEY`, the key of the E2B account its
  sandboxes run on ("The provider"). `CONSOLA_SESSION_TEMPLATE` (optional, no
  secret; `sessionTemplateFrom`, `^[a-z0-9][a-z0-9-]{0,62}$`, a start failure
  otherwise) names the template to start sessions from instead of
  `consola-session`, and the host's `template:build` builds under the same
  name: a branch
  can build `consola-session-<branch>` while another runner keeps the real one.
- **Start failures**: `consola-runner: …` on stderr, exit 1, nothing on
  stdout. A bad flag (with the usage), a `--cell-url` that is not `wss:` or is
  `ws:` to a host that is not loopback, or carries user info,
  a query or a fragment (it is logged; `cellUrlProblem`), no secret, a
  repository `isRepository` refuses, no API key (no harness to offer), and no
  sandbox provider (no `E2B_API_KEY`). No message quotes a secret.
- **The provider.** `runnerCommand(argv, env, providerFor)` takes the provider
  from a factory of the environment (`ProviderFor`). Production's
  (`productionProvider`) is E2B's (`new E2BProvider({ apiKey })`, from
  `@consola/sandbox/e2b`), on the account where the `consola-session` template
  is built, with `E2B_API_KEY`. The runner's source reads the key and hands it
  over, never leaving E2B's SDK to find it in the process's environment, so it
  is one of `RUNNER_SECRET_VARIABLES`. With no key there is no provider, and
  the runner fails at start; it never falls back to a fake. Tests run
  `testing/localRunner.ts`, the same command on `testing/localProvider.ts`,
  whose sandboxes' processes get the sandbox's variables over only
  `MACHINE_VARIABLES` of the test machine (`PATH`, the home and XDG folders,
  the temporary folder, the locale), never the runner's own environment, so a
  test can check what a sandbox was given (its `printenv`;
  `localProvider.test.ts`). Its sandboxes have the template's finish script
  too (`SESSION_FINISH_ARGV`: SIGTERM to the session's host, 1 when none runs),
  and a sandbox's stop sends SIGTERM to what still runs that was not asked to
  finish, or, with `CONSOLA_TEST_SANDBOX_STOP=kills` (`stopKillsForTests`),
  SIGKILL to all of it, as E2B's stop destroys a sandbox.
- **A session's sandbox** (`adapters/sandboxSessions.ts`). A `session.start`
  for a repository or harness the runner does not offer is `failed`, with no
  sandbox (`offerRefusal`). Otherwise the sandbox is created from the template
  `consola-session` (or `CONSOLA_SESSION_TEMPLATE`'s, both read with
  `@consola/runner-protocol`'s `readSessionTemplate`, as the host's
  `template:build` reads them) with `CONSOLA_SESSION_ID`, `CONSOLA_HARNESS`,
  `CONSOLA_REPOSITORY`, `CONSOLA_PASS_PUBLIC_KEY`,
  `CONSOLA_SESSION_IDLE_MINUTES`, `GIT_TOKEN` and the API key of that harness
  alone (`sandboxEnvFor`), and runs `consola-session-start`, its output only
  listened to (`keepOutput: false`). It is created locked, with no
  `publicPorts`: every port the sandbox listens on (a dev server the person
  approves included) needs the provider's credential, which no browser holds.
  The runner reports it with the host's address (`hostHeaders`), the cell keeps
  it sealed, and the session gateway (`apps/session-gateway`) adds it to the
  browser's requests once it has checked their pass (Linear: "10.5 A session
  gateway: sandboxes stay private, the browser reaches the host through
  Consola", https://linear.app/consola/issue/CON-105). So a chat that does not
  go through the gateway reaches nothing. A second start for a session held is
  ignored; a start once the runner is stopping is `failed`, with no sandbox,
  since nothing would stop it.
- **A session with no repository** (a `session.start` that leaves
  `repository` out: an agent run of a factory that names none). It is checked
  for its harness alone. Its sandbox gets no `CONSOLA_REPOSITORY`, and no git token, neither
  `GIT_TOKEN` nor `GH_TOKEN`, whatever the runner holds (`sandboxEnvFor`), so
  its agents can push nowhere; the start script clones nothing and leaves
  `/workspace/repo` empty, where the host works. An agent run's files still go
  under `AGENT_RUN_FACTORY_DIR`. The templates built before 2026-11-27 clone
  unconditionally, so such a session fails there until they are rebuilt
  (`packages/host/sandbox-template/README.md`).
- **A sandbox's own lifetime** (`sandboxLifetimeSeconds`). Its provider stops
  it when its lifetime runs out (`@consola/sandbox`, a hard maximum), which is
  what stops a sandbox whose runner died, and what stops it at the cap should
  the runner's own stop then fail (a stop is asked once). Where the provider
  renews lifetimes (`keepAlive`, as E2B does), a sandbox is leased for
  `SANDBOX_LEASE_SECONDS` (ten minutes) and renewed every
  `SANDBOX_LEASE_RENEW_SECONDS` (three) while the runner holds the session, at
  a fixed rate: each renewal is a fiber of its own, so one that hangs (up to
  `SANDBOX_CALL_TIMEOUT`) never holds back the next, a failed one is logged,
  and the lease runs out only after the three asked within it fail in a row.
  It is never given past the lifetime cap, measured from the session's start
  (what is left of it, in whole seconds, once that is shorter than the lease;
  one second at least). With a provider that cannot renew, the sandbox is made
  with all that is left of the cap. So a sandbox outlives a dead runner by ten
  minutes at most, and its cap by no more than the second a lifetime is
  counted in and the time its provider takes to answer. The provider may also
  stop it up to that second before the cap, so the runner's own stop at the
  cap comes first (`lifetimeStopAfterMs`, "Backstops").
- **What a line becomes** (the protocol's `readSessionLine`, `updateForLine`;
  stdout arrives in chunks, `HostLineBuffer` makes them lines). `ready` exposes the port it names
  (never a fixed 7420) and says `{ status: 'running', hostUrl, hostHeaders }`
  with the provider's address, once it is an origin the cell takes
  (`isHostUrl`), and the headers a request there needs (`exposePort`'s
  `headers`: a locked sandbox's credential, empty for public ports, checked by
  `isHostHeaders`, logged nowhere), which the cell keeps sealed and its
  callers add; an address or headers that cannot be had fail the session and
  stop its sandbox. The two are said again with `running` after every
  `hello`. `title` says the title, and `agent-run` the run's report (`agentRun`, below).
  `sandbox-link` (42.49, CON-217; the protocol's "Sandbox links") exposes the
  port it names, judged as the line is read (`sandboxLinkRefusal`): only after
  `ready` and before the session's end, never the host's own port, never one
  the sandbox provider's own services hold (its `Sandboxes.reservedPorts`, and
  the protocol's `SANDBOX_PROVIDER_PORTS`, which `bin.test.ts` holds E2B's
  within: a link to E2B's daemon would hand over the whole sandbox), each port
  once and `SANDBOX_LINKS_PER_SESSION_MAX` at most; the provider's call then
  runs on a fiber of its own, within `SANDBOX_CALL_TIMEOUT`, so the lines
  behind it go on being read. It says `{ link: { port, url, headers, endsBy } }`
  (`endsBy` the lifetime cap, in seconds), again after every `hello` behind
  `running`; a port that cannot be exposed, or at an address or with headers
  the cell does not take, is logged by its number, never the session's
  failure. It names no one: who may open a link is the cell's to say. The start script's `clone-failed` says `failed` with its
  message, and is read only before `ready` (the script prints it before the
  host runs). `status`, `dev-pass`, the host's `exit` and anything unreadable
  say nothing, and the record's lines go to that session's own copy instead
  ("Copying a session's record out", below). Once a session's end is said, a
  later `ready` exposes nothing. A record line (one that starts
  `{"type":"record-`, `RECORD_LINE_START`, as the host writes one: `type` its
  first key) is read up to `CONVERSATION_RECORD_LINE_MAX_BYTES`
  (`MAX_LINE_BYTES`, the frame limit less 64 KiB), and any other line up to
  64 KiB (`MAX_OTHER_LINE_BYTES`), each counted in bytes of UTF-8 as the pipe
  carries them, never in UTF-16 code units; a longer one is dropped whole (a
  record line dropped so is one the copy did not take, and its seal says so).
  A line is kept in the pieces it came in and joined once, at its newline, and
  its kind is decided once its first 16 characters have come, so a long line
  in small chunks costs its length, never its square: a record line of
  megabytes read again at every 512 B chunk held the runner for seconds,
  past every session's pong.
  The lines are untrusted: the agent in the sandbox can print on the host's
  stdout, so any line may be its own. Each stream is read for its own
  sandbox's session alone, and a line moves nothing but that session. Only
  the first `ready` exposes a port, of that sandbox; a `title` or an
  `agent-run` is scrubbed and bounded before the cell hears it ("Secrets",
  below); an `exit` starts the backstop that stops that sandbox, and lets
  its end read as the host's own. `hostUrl` and `hostHeaders` are the
  provider's, never a line's text.
- **An agent run's sandbox** (a `session.start` with `agentRun`; the protocol's
  `AGENTS.md`, "Agent runs"). Nothing else about an ordinary session changes.
  - Its variables (`sandboxEnvFor`) add `CONSOLA_AGENT_RUN`
    (`/workspace/.consola/agent-run.json`, `AGENT_RUN_FILE`), `CONSOLA_CHECKOUT_REF`
    and `CONSOLA_CHECKOUT_SHA` when the run names a `checkout`, and `GH_TOKEN`, the
    git token's value, when the runner has one and the run has a repository, so `gh`
    acts as the token's user.
  - Once the sandbox is made and before its start script runs, the runner writes
    each of the run's `files` at `/workspace/factory/<path>`
    (`AGENT_RUN_FACTORY_DIR`) and the whole run as JSON at `AGENT_RUN_FILE`
    (`agentRunFilesFor`, eight at a time), all within `SANDBOX_CALL_TIMEOUT`. A
    write that fails or takes longer fails the session, naming the file, and
    stops its sandbox, like a failed `create`.
  - **Its relay tokens** (a run whose agents name MCP servers, `AgentRun.relay`,
    CON-269): one for each agent that names one. `AGENT_RUN_FILE` holds the
    relay with every token taken out; the tokens go alone, as one JSON object
    from agent to token, in `AGENT_RUN_RELAY_TOKENS_FILE`
    (`/workspace/.consola/agent-run-relay-tokens`), which the sandbox's
    `CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE` names (a path, never a token) and the
    start script hands the host as `--agent-run-relay-tokens`. The host reads it
    once and deletes it before any CLI starts (`packages/host/AGENTS.md`,
    "Agent runs"), so no token sits in a file an agent can find, a variable or a
    command line. The sandbox has one user, so nothing but that order keeps an
    agent from the file: no agent runs before the host has read it. A template
    older than this hands no tokens file, and its host refuses the run's `relay`
    (a field it does not know), so the run fails rather than run with fewer
    servers. Each token is the session's own secret (`sessionSecretValuesOf`):
    see "Secrets".
  - The start script fetches the checkout's ref after the clone, through the same
    helper, checks its commit out detached and starts nothing unless `HEAD` is
    that commit (a failure is its one `clone-failed` line), then passes
    `--agent-run "$CONSOLA_AGENT_RUN"` to the host.
  - The host's `{"type":"agent-run","state":…,"summary"?:…,"agents"?:[…]}` line
    (`HostLine`, read by `readHostLine`, which reads its report with
    `readAgentRunReport`) becomes `session.update { sessionId, agentRun }`, scrubbed (`scrubAgentRunReport`: summaries and ids, then bounded
    to `AGENT_RUN_SUMMARY_MAX`; a dispatched agent whose name holds a secret is
    left out). The last report is kept and said again with the session's
    `running` state after every `hello`.
  - `scripts/agent-run-smoke.ts` plays the cell for one run against the real
    runner, from the repository's root: `node --env-file=packages/runner/.env
    packages/runner/scripts/agent-run-smoke.ts --repository <owner/name> --agent-run
    <file.json> [--harness claude] [--timeout-minutes 45]`. It prints each update as
    a line, the run's summary at its end, and, for a client to watch the chat
    with, the host's socket address, the session's id and a fresh pass every
    four minutes (and on SIGUSR1); it stops the session and
    the runner, and exits 0 only for `done`.
- **What an end becomes** (`updateForExit`), said once, the cell's stop always
  `stopped`. Before `ready`, any end the cell did not ask for is `failed` (the
  cell keeps a starting session starting on a `stopped`), with the last line on
  stderr for a non-zero exit. After it, the host's own exit (its `exit` line) and
  the runner's stop are `stopped`; a non-zero exit is `failed` with the last line
  on stderr; a signal from elsewhere is `failed` ("The session's sandbox
  ended."), and so is exit 0 with no `exit` line, since the host ends that way
  only when something in the sandbox stopped it. A provider's failure (quota, a
  missing template's `not-found`) is `failed` with its message.
- **A ready host finishes first.** Before the runner stops a ready session's
  sandbox for the cell's `session.stop`, the lifetime cap or its own shutdown,
  it asks the host to finish (`finishHost`): it runs the template's finish
  script (`SESSION_FINISH_ARGV`, `consola-session-finish`), which sends the host
  SIGTERM, on which the host prints its record's `record-done` as it stops. It
  then waits for that line, the command's end or `HOST_FINISH_GRACE` (10 s,
  over the host's 8 s for its thread's stop and the catch-up, and under its
  15 s shutdown grace), whichever
  comes first, and stops the sandbox. A finish script that is not there (a
  template built before it: exit 127) or finds no host (exit 1) is logged and
  waited for not at all, and a finish under way when the runner begins to stop
  ends by half the shutdown's bound, so the stops keep the rest. A session that
  failed, and one the backstop after an `exit` line stops (`exit-line`: its host
  is ending by itself), are stopped without one. A host that said `exit` and is
  stopped another way (the cell, the cap, the shutdown) is asked all the same:
  it printed `record-done` before its `exit` line, so the wait ends at once.
  The lifetime stop begins `SANDBOX_STOP_TIMEOUT` and `HOST_FINISH_GRACE`
  before the cap, so both are over by it.
- **Backstops.** The sandbox is stopped whenever its session ends: when its
  command ends, and at once when the session fails while its command runs on
  (a failed clone, a port that cannot be exposed), since an ended session is
  in no `hello` and the cell could never ask for that stop. The
  runner also stops it on the cell's `session.stop`, `EXIT_LINE_GRACE` (30 s,
  over the host's 15 s shutdown grace) after the host's `exit` line, at the
  lifetime cap (`--max-session-minutes`), and on SIGTERM or SIGINT, when it says
  each session's end while the socket is still open, then stops every sandbox,
  then closes the socket (1001) and exits 0. Its stop for the cap comes
  `SANDBOX_STOP_TIMEOUT` and `HOST_FINISH_GRACE` (30 s and 10 s) before it
  (halfway to a cap under 80 s; `lifetimeStopAfterMs`): the provider stops the sandbox at the cap, or up to a
  second before it, and were it first the session's command would end before
  the runner's stop, and read as a sandbox that ended by itself (`failed`). So
  the runner's stop is asked first, and over by the cap, and the session is
  `stopped` (`sandboxSessions.test.ts`, a provider whose sandboxes end in real
  time at their lifetime). A sandbox's stop is asked once per
  session, and a stop that fails is asked again (`STOP_ATTEMPTS`, 3, after
  0.5 s then 1 s), each failure logged with its reason; all of it within
  `SANDBOX_STOP_TIMEOUT` (30 s) while running. Once the runner begins to stop,
  a deadline is set `SHUTDOWN_STOP_TIMEOUT` (10 s) from that moment, and every
  sandbox's stop and every wait for a stopped sandbox's command (otherwise up
  to 10 s, `STOPPED_COMMAND_WAIT`) ends by it, however late it began: a stop
  that begins 1 s into the shutdown gets the 9 s left. That leaves the
  socket's close its 3 s inside the 15 s grace. Past either bound, it is
  logged and the session's end is said anyway.
- **A provider's calls are bounded.** `create`, `start` and `exposePort` (E2B
  makes network calls for each) fail the session past `SANDBOX_CALL_TIMEOUT`
  (60 s): `The sandbox was not made within 60 s.`, `… did not start the
  session …`, `… did not expose the session's port …`, and the sandbox, if
  there is one, is stopped. A provider cannot be told to give up a call, so a
  sandbox made after its create timed out is stopped as it arrives (logged).
  These bounds are not the shutdown's: a call still pending when the runner
  stops can outlast the grace, and the forced exit is what ends that.
- **The forced exit.** However the runner begins to stop (a signal, a
  replacement, a failure), it first arms it (`RunnerStopping`, which
  `runRunnerProcess` provides), the backstop should stopping still hang: past
  15 s it exits 1, saying "the runner did not stop in time" (`bin.test.ts`,
  a sandbox whose create never returns: `CONSOLA_TEST_SANDBOX_CREATE=hangs`,
  `LocalProvider`'s `createHangsForTests`).
- **The socket** (`adapters/cellSocket.ts`, on `ws`: Node's own WebSocket cannot
  portably send `Authorization`). Each connection opens with `hello` (the offer,
  `runningSessionIds`, `endedSessions`, and `copyingSessionIds`, the sessions
  whose record is still being copied), then every live session's state
  again (`running`, its address and title), since the cell may drop updates
  that went on a socket it replaced, then every record message the cell has
  not acknowledged, in order (below). An update while the socket is down is not
  queued; an end is held for the next `hello` (`EndedSessions`). Once it went
  out, a ping follows it, and it is heard only when that ping's pong comes back
  (the cell reads a socket's frames in order); should the connection close
  first, however long it was open, the end goes again in the next `hello`. An
  id is never listed as running and ended at once. A `hello` over the socket's
  frame limit (`RUNNER_SOCKET_FRAME_LIMIT_BYTES`, the protocol's 4 MiB) sends
  its ends without their messages. A drop is dialled again
  after a jittered wait doubling to 30 s (`reconnectDelayMs`), starting over
  once a connection has held 10 s. A close with 4000 means another process with
  this secret said hello and replaced this one: it stops its sandboxes (as at
  SIGTERM, within the shutdown's bound), stops dialling and exits 1 saying so,
  so two runners sharing a secret never take the socket from each other in a
  loop. Frames over 4 MiB close the socket (1009); a frame
  `readCellMessage` refuses is logged with its reason and dropped. A record's
  `record.ack`, `record.resend` and `record.refused` go to the copies
  (`bin.ts`), and a record's message goes only on a socket that said `hello`
  (`sendRecord`). A failure of
  the runner's own while connected ends that connection, never the dialling.
  **The heartbeat** (`Pings`): a ping at least every `HEARTBEAT_INTERVAL_MS`
  (25 s), each carrying its number, which the pong echoes; a ping unanswered
  for `PONG_TIMEOUT_MS` (10 s) drops the socket (`terminate`) and dials again,
  so a socket that died without a close (a NAT that forgot it, a laptop that
  slept, a cell gone without a reset) is not written into for the minutes TCP
  takes to notice. The cell answers pings as `ws` does by default.
- **Secrets.** It never logs its environment. Its secret variables are one
  list, `RUNNER_SECRET_VARIABLES` (`core/runnerDecisions.ts`): the runner
  secret, the git token (and `GH_TOKEN`, which an agent run's sandbox gets),
  each harness's API key and `E2B_API_KEY`, and
  `bin.test.ts` fails on a secret-named variable the runner's source reads that
  the list lacks. Its log lines (stderr, `consola-runner: …`)
  and every update are scrubbed of those variables' values (`secretValuesOf`,
  `scrubSecrets`, as they are and URL-encoded, each made the protocol's
  `REDACTED`, as the start script makes the git token), errors and
  titles before they are bounded to 1000 characters, an agent run's report
  before it is bounded to the protocol's caps (`scrubUpdate`), a
  command's stderr as it arrives, before its tail is cut (`StderrTail` holds back
  what may start a secret split across chunks), and what a record line carries
  (its head, each event, each app document's entry) before the copy holds it,
  in every string and key (`JsonScrubber`, below). `hostUrl` is the provider's
  address, checked as an origin, never the sandbox's text. Stdout stays empty.
  A session's own secrets join the runner's for that session alone
  (`sessionSecretValuesOf`: each agent's relay token): its updates, its
  agent run's reports, its stderr's tail and its record's copy (each copy's
  `JsonScrubber` is made with them as its head is taken) are scrubbed of both,
  and every log line of every live session's, since a log line may name any
  session. The host cuts a run's summaries before the runner scrubs them, so one
  as long as its cut may end part-way through a secret, which then matches
  nothing: that start is taken out too, as `StderrTail` takes it out, there and
  before every `…` in the text. The host takes the relay tokens out first; this
  is the second wall, and covers the runner's own secrets. A token printed in the sandbox reaches the cell as `[redacted]`.

## Copying a session's record out

A cloud session's conversation lives in its sandbox's memory, and the sandbox
stops. Its host prints the session's record on stdout as lines (from 42.23,
CON-191), and the runner copies it out to the cell in numbered batches and
seals it when the session ends; the cell keeps it and serves it back
(`apps/cloud-api/AGENTS.md`, "An ended session's record"). The rule is the
protocol's (`packages/runner-protocol/AGENTS.md`, "Copying a record out"),
which is authoritative; this is the runner's side of it. The decisions are
`core/recordCopies.ts` (`RecordCopies`, handed the time, answering what to send
and log), the clock and the sends `adapters/recordCopies.ts`
(`makeRecordCopier`, whose `run` ticks every `RECORD_TICK`, 250 ms, for the
runner's life).

- **Each stream is its own session's.** `sandboxSessions.ts` hands a record line
  (`record-head`, `record-event`, `record-app-document`,
  `record-app-document-chunk`, `record-done`, `isRecordLine`) to the copy of the
  session whose sandbox printed it, keyed by that session's id, never by
  anything the line says. Nothing a line carries
  is read for what it means: the events and documents go on as they came.
- **Scrubbed first.** What a line carries (the head, an event, a document's
  entry) has every secret the runner holds taken out of its strings and keys
  (`JsonScrubber`, the value scrubbed, never its JSON text, so the JSON stays
  whole), and is measured after the scrub. The agent can print a token into
  its conversation, and the record is kept by the cell for good.
- **A document's chunks are never changed** (42.46, CON-214): the cell checks a
  document's bytes against its hash, so a scrub would only spoil them. A chunk
  that holds a secret, alone or joined to the end of the chunk before it of
  the same bytes (the tail, as long as a secret's longest form,
  `JsonScrubber.reach`, so one cut across two chunks is seen), is left out and
  logged, and so is one that fits in no batch; neither cuts the copy, and the
  cell, finding that document's bytes not whole, leaves it out and names it.
  A host prints a document's chunks right after its entry, so a copy follows
  one document's chunks at a time (`chunking`): the entry just taken, until
  any other line or its last chunk (its bytes reach the length the entry
  says). A chunk of another hash, or of a document one of whose chunks was
  left out, is left out and logged, so a host that prints chunks of many
  hashes never has the runner hold a tail for each. The tail is a string of
  its own (`ownCopy`: a slice would keep the whole chunk's text alive),
  counted in what the copy holds, so the runner's holds cap covers it, and
  dropped with its document's chunks or once the copy takes no more lines.
  A batch carries its chunks in `appDocumentChunks`, after its documents, and
  only when it has some. Chunks are not counted in `taken`.
- **Batches.** The head starts the copy; each event and document joins the
  next batch, and a batch goes `RECORD_BATCH_WAIT_MS` (1 s) after its first
  line, or at once when the next would not fit beside it. Batch 0 carries the
  head alone of all; a later batch holds at least one event or document. Every
  batch is measured as the cell counts it (`conversationRecordBatchBytes`, the
  next one item by item, its JSON as written again, so a `1e20` counts 21
  bytes), never over `CONVERSATION_RECORD_BATCH_MAX_BYTES`, and the record's
  batches never past `CONVERSATION_RECORD_MAX_BYTES`. An event or document
  that fits in no batch, or would take the record past its cap, cuts the copy:
  what came before is sent, nothing after is taken, and the seal says
  `too-large`. Every message is read back as the cell reads it
  (`readRunnerMessage` of its JSON) before it is held; one its own reader
  refuses (a head naming another session's thread, which the agent can print)
  drops the copy, unsent, logged with the session's id.
- **What is left out.** A line before the head, a second head, and anything
  after the host's `record-done` are not taken, so the counts tell.
- **The seal.** When the session ends, once every line of its command is read
  (whatever ended it: the cell's stop, the host's idle exit, the lifetime cap,
  a crash, the runner's own stop, which seals before the socket closes; a stop
  of the runner's or the cell's asks a ready host to finish first, so its
  `record-done` is among those lines), the
  pending batch goes, then `record.seal` with the runner's end: `endedAt` now,
  and `cutOff` from `cutOffForHostCopy(done, taken)` (no `record-done` is
  `unfinished`; counts other than the lines taken are `copy-fell-behind`), or
  `too-large` when the runner cut the copy. A session whose host printed no
  head has no record, and nothing is sent. The runner never assembles or seals
  the record's contents: the cell does.
- **Held until acknowledged.** Every message is held, as the JSON it was first
  sent as, until a `record.ack` (cumulative) covers it; the copy is done once
  its seal's is. Pending items are held as their JSON too, and a batch's JSON
  is put together from them, never parsed and written again.
- **A budget out on a connection.** At most `RECORD_IN_FLIGHT_MAX_BYTES`
  (16 MiB) of record messages are out on a connection and unanswered; the rest
  wait, the copies oldest first and each copy's in order, and go as the cell's
  answers free the budget (a message larger than it goes alone, once nothing
  else is out). The cell reads every runner's messages in one queue and closes
  the socket whose frame would take what waits there of the runner, across
  all its sockets, past `RUNNER_QUEUED_MAX_BYTES` (48 MiB, three times this
  budget; `apps/cloud-api/AGENTS.md`, "The runner's socket"), so a backlog
  after a long disconnect, or a cell that is slow, drains as the cell answers
  and never lands in its queue whole. The two numbers move together: three
  windows leave room for one still waiting in the queue, the probes sent while
  its answers are overdue (below), and, after the socket drops and comes back,
  the next window while the last one's frames still wait there. A close frees
  the budget: the next `hello` starts it again.
- **Sent again**, in order and within the budget: after each `hello` (all that
  is held); and on a `record.resend`, from its number, once per gap (a resend
  from the number the cell last asked one from is ignored until an ack moves
  past it). An answer never says that an earlier message was lost: the cell
  answers in the order it read, but a message sent again may still wait there
  as it was first sent, so nothing is sent again because a later one was
  answered.
- **Probed when its ack is overdue.** A copy the cell has not acknowledged for
  `RECORD_ANSWER_OVERDUE_MS` (30 s), since the latest of its oldest message's
  last send, its last probe and the cell's last ack of it (never another
  copy's answers, nor a resend the runner ignored), sends one message out
  again, alone, and nothing else: the rest stay out, since a cell that was
  only slow still holds them in its queue. Which one: its newest out, whose
  answer says what the cell holds (an ack of a message it holds, or a
  `record.resend` from the first it lacks, which the runner acts on, so what a
  cell lost, a store that failed or a database that was down, goes again at
  once); or, while a resend the runner acted on is in force, the message that
  resend asked for, which the cell answers with an ack, since it holds every
  message below it. That resend stays in force: through a slow cell, its later
  resends from that number answer the first sends it read past the gap while
  what went again still waits in its queue, and acting on one would send all
  of it a third time. Each probe of a copy in a row doubles the wait, up to
  `RECORD_ANSWER_OVERDUE_MAX_MS` (5 min), starting over once an ack moves the
  copy. One probe is out at a time on a connection, in rounds: a round ends
  twice the wait after its probe, doubling with each probe in a row the cell
  gives no answer about, up to the same five minutes (probes at 30 s, 90 s,
  210 s, 450 s, then every five minutes), and an answer about the copy probed
  starts them over. A probe the cell has given no answer about by its round's
  end passes on, to the next copy whose ack is overdue after the one probed
  last, the copies oldest first, coming round to that one last. So a copy
  whose store always fails cannot keep the probe from one that lost only its
  newest message, and a queue that does not move gets one message a round,
  never one per copy, and never the window. A `record.refused` drops the copy.
- **Given up** (dropped, logged with the session's id) at the first of: its
  oldest unacknowledged message unacknowledged for
  `CONVERSATION_RECORD_GIVE_UP_MS` (an hour) of time connected (a `hello` to the
  socket's close); that message sent `CONVERSATION_RECORD_RESENDS_MAX` (60)
  times, the first included (the next send is not made); and, across every
  copy, more than `CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES` (256 MiB) held
  (unacknowledged messages and what is read and not yet batched), past which
  the oldest copies go, the one whose oldest unacknowledged message (or first
  unbatched line) came first, each logged. What it holds is a running total,
  never counted again.
- **Listed while it is copied.** `hello`'s `copyingSessionIds` names every copy
  with a head that is not dropped, from its head (so before the session leaves
  `runningSessionIds`) until the cell acknowledges its seal. A dropped copy is
  listed no more, so the cell seals what it holds `unfinished` at the next
  `hello`.
- **Known limits.** The copies live in the runner's memory: a runner that
  restarts loses them, and the cell seals what it holds `unfinished` at the
  restarted runner's `hello`, but only for records of sessions that runner
  started, by its `--runner-id` (cloud-api's `listUnsealed`). A runner that
  restarts under another id leaves its old sessions' records `copying` for
  good, so keep the id stable across restarts.

  A copy dropped while its session runs (given up, refused, its own reader's
  refusal, the holds' cap) is listed no more, but the cell seals what it holds
  of it only as it judges the next `hello`, so until the socket next reconnects
  the record reads `copying` at the cell. And the holds' cap goes oldest first:
  while the cell is away, a flood of new copies (many sessions printing large
  records at once) can push out honest older ones.

  An honest runner stays within the cell's 48 MiB unless its queue stops
  moving for a long while: a queue that does not move at all gets a window and
  a probe of up to 4 MiB a round (at 30 s, 90 s, 210 s, 450 s, then every five
  minutes), which pass it after about half an hour; and each time the socket
  drops and comes back during it adds the next window, so a second time passes
  it. Past it the cell closes
  the socket (4001), and the runner dials again and sends what was not
  answered, so nothing is lost; but while the queue still holds that much,
  each new socket's first frames close it again, until the queue moves.
  `core/recordCopies.test.ts` plays the copies against such a cell
  ("against a cell that reads all of a runner's sockets in one queue": a
  stall of half a minute, four and twenty minutes, one with a reconnect in
  it, a backlog through a slow cell, a store that failed once, a database
  down for two minutes, a store that failed once in a cell of 250 KiB/s whose
  resends still wait in its queue when the probe goes, and a copy whose store
  always fails beside one that lost only its seal). Through the slow cell one
  message goes a third time, the probe, and its queue holds under two
  windows; before the resend stayed in force, the whole window went a third
  time and the queue reached 37 MiB.

  The probe goes round the overdue copies one a round, so a copy that lost
  only its newest message waits behind every overdue copy ahead of it in
  turn: behind thirteen whose stores always fail, all overdue at once, it is
  still probed within its hour (at 57.5 minutes), behind more it is given up
  first. And when what a resend sent again is lost too, it takes two probes
  to send it all once more: the first brings the message the resend asked
  for, and half a minute after its ack the next brings the newest, whose
  resend sends the rest again.

  **A stop on E2B is graceful only through the finish script.** E2B's stop
  destroys the sandbox at once, so a host the runner did not ask to finish
  never prints `record-done`, and its record seals `unfinished` though nothing
  was lost. The runner asks first ("A ready host finishes first", above), so
  that holds only for a template built before the finish script, a host that
  takes past `HOST_FINISH_GRACE` to finish, and an end the runner did not ask
  for (a crash, the provider's own lifetime stop).

## Tests

`bin.test.ts` runs `testing/localRunner.ts` against a cell of its own (a `ws`
server on loopback), with only the machine's `PATH`, home and temporary folder
of the test's environment (`MACHINE_VARIABLES`) and the test's stand-ins, so no
key or setting of the developer's shell reaches it: the secret in the upgrade,
`hello`, a `session.start` with a real key, `running` at
`http://127.0.0.1:<port>` where the stand-in host answers, then SIGTERM:
`stopped`, the socket closed with 1001, exit 0, no process left, and no secret
on stderr. With
`CONSOLA_TEST_SANDBOX_STOP=hangs` (`LocalProvider`'s `stopHangsForTests`) no
sandbox's stop returns: SIGTERM still says `stopped` and exits 0, and a
replacement (4000) exits 1 saying why, both within the grace. With
`CONSOLA_TEST_SANDBOX_CREATE=hangs` no create returns: SIGTERM exits 1 past
the grace, saying the runner did not stop in time. With the stand-in's
`--record`, a session's record reaches the cell in its first batch, the cell's
stop seals it whole though the local sandbox's stop kills its processes at once
(`CONSOLA_TEST_SANDBOX_STOP=kills`, as E2B's does), since the runner asks the
host to finish first, and the seal the cell did not acknowledge goes again after
the next `hello`, which lists the session; with `--record-thread`, nothing of
the record is sent, and the log says why.
It runs the real bin for each start failure, for a SIGTERM while it loads, and
on E2B for the modules it loads ("It loads no agent code"). No test starts a
CLI or an agent: a local sandbox runs the stand-in host.
`sandboxSessions.test.ts` drives the sessions over the fake provider (a
session's record lines reach its own copy alone, scrubbed, and its end seals
it; the cell's stop, the lifetime cap and the runner's stop ask a ready host
to finish first, so its record seals whole, while a template with no finish
script, or a host that does not finish within the grace, leaves it
`unfinished`), `cellSocket.test.ts` the socket against a `ws` server (`copyingSessionIds`
and the resends after `hello`), and `core/recordCopies.test.ts` the copies'
rules, against the protocol's own judge as the cell keeps it, and against a
cell that reads all of the runner's sockets in one queue and counts what
waits there (stalls, a reconnect, a backlog, failed stores), never past its
48 MiB.
`@consola/cloud-session-e2e` runs the same runner against the built cloud app,
end to end, its sandboxes running the real host, and the stand-in with
`--record` for the case that reads a sealed record back from the app
(`packages/cloud-session-e2e/AGENTS.md`).

## Running it

```bash
pnpm --filter @consola/runner test        # vp test run (Vite+), config in vite.config.ts
pnpm --filter @consola/runner typecheck   # effect-tsgo
node --env-file=packages/runner/.env packages/runner/src/main.ts \
  --cell-url ws://127.0.0.1:3100/api/runner --runner-id demo-runner   # from the repo root
```

The runner loads `@consola/runner-protocol` and `@consola/sandbox` from their
built `dist/`, which a fresh checkout does not have. Build them once first, and
after changing either: `pnpm exec turbo run build --filter=@consola/runner^...`
(the package's own `test` and `typecheck` through Turborepo do it for you, as
`pnpm test` does, and so does `pnpm dev:cloud:all`).

Its settings live in `packages/runner/.env`, made by copying `.env.example`
beside it, which says what every line is for: `CONSOLA_RUNNER_SECRET` (the
API's `RUNNER_SECRET`), `CONSOLA_RUNNER_REPOSITORIES`, `E2B_API_KEY`,
`ANTHROPIC_API_KEY` and `GIT_TOKEN`. It is never committed, and `pnpm install`
links a worktree's to the main checkout's. `pnpm dev:cloud:all`
(`tools/dev-cloud.mjs`) starts the runner once the API answers, when that file
exists and the API's `.env` sets `RUNNER_SECRET`; a runner's `.env` still at
`packages/host/.env`, where it lived while the runner was the host's, is read
there, with a line saying to move it. The whole local cloud session demo, the
template and the gateway included, is `packages/host/AGENTS.md`'s "Local cloud
session demo".

## Licensing

`@consola/runner` is AGPL-3.0-only, Consola's own code. It bundles nothing and
is never published: it runs from source on Consola's servers. Its one
third-party SDK is E2B's, an ordinary dependency of `@consola/sandbox`, loaded
only by production's provider. It carries no agent SDK, closed-source or not
("It loads no agent code"). Fixtures and examples use Acme, Sprocket and the
`sprocket` org, never real names.
