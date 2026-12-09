# AGENTS.md

This file guides coding agents working in `apps/runner` (`@consola/runner`).
`CLAUDE.md` imports it with `@AGENTS.md`, so Claude Code reads it too. The
repository's guide is the root `AGENTS.md`. Paths below are relative to
`apps/runner`.

## What it is

A pool runner, `consola-runner`: it long-polls its cell, the cloud app's
shared pool (`apps/cloud-api/AGENTS.md`, "The runner pool"), over HTTPS, claims
the sessions it is offered, and runs each in a sandbox of its own, through
`@consola/sandbox`, where the template's start script clones the repository and
runs the session's host, `consola-host session` (`@consola/host`,
`packages/host/AGENTS.md`). It holds each session's lease while it runs it,
says what each session's host prints to the cell, copies each session's record
out to it ("Copying a session's record out", below), stops each sandbox whose
session ends and lets each lease go once its session's end and its record are
taken. It takes over the sessions of a runner that went away ("Taking a session
over", below), and as it stops it leaves its own running for another runner to
take over.
It runs no conversation itself, and holds no workspace's credential: a
session's model key and git token come with its claim. The design is "Cloud ·
Design: Shared runner pools",
https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38;
the calls are the protocol's ("The pool's calls").

It was a role of the host (`consola-host runner`) until the plan split it out
(Linear: "Agent UI · Plan: Agent packages after the t3 fork", "Splitting the
host", https://linear.app/consola/document/agent-ui-plan-agent-packages-after-the-t3-fork-a21c90624a08).
The three programs ship apart: the runner deploys to Consola's servers (where
is outside this repository), the session host ships inside the E2B template
(`packages/host/sandbox-template/`), and the machine host with the desktop app.
The messages are `@consola/runner-protocol`'s; read its `AGENTS.md` first.

## It loads no agent code

The runner holds the most secrets of the three (the pool's secret, the E2B
key, and the model key and git tokens of every session it holds), so it loads
nothing it does not need: no t3 code, no agent SDK, no orchestration, harness
or conversation package, and no host.

- **Its packages.** `package.json`'s `dependencies` are exactly
  `@consola/logging`, `@consola/runner-protocol`, `@consola/sandbox`,
  `effect`, `@effect/platform-node` and `openapi-fetch`, and no field names
  agent code (`boundary.test.ts`, "the package"); `ws` is not among them.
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
  that among the modules it loaded (`AGENT_CODE`), and no `ws`, while the
  runner's own files, the protocol, the sandbox interface, `openapi-fetch` and
  its log (`@consola/logging`, with pino and `@opentelemetry/api`) are there.
- **The host's bundle holds none of it.** `@consola/host`'s `bundle.test.ts`
  finds no file of this package, of `@consola/sandbox` or of E2B's SDK among
  the bundle's inputs: none of the runner's code reaches a sandbox the agent
  controls.

## The rings

Imports point inward only; `src/boundary.test.ts` fails on any that does not.

- `src/core/` holds the pure decisions (`runnerDecisions.ts`): what each line
  a sandbox prints and each way a sandbox ends tell the cell, what a sandbox is
  given, and what is kept out of what the cell hears; how each session's record
  is copied out (`recordCopies.ts`, handed the time); the leases it holds on
  the shared pool's sessions (`leases.ts`: when to renew one, the jittered wait
  before a call the cell did not answer is made again, and the `LeaseBook`,
  the one record of which lease the runner holds for each session and where
  its end stands); and the secrets it scrubs (`sessionSecrets.ts`: its own,
  and each held session's model key and git tokens from its claim to its
  release); and the runner's log, the port its adapters say what happened
  through (`log.ts`: `Log`, each line an Effect, and `effectLog`, which makes
  one of a logger that writes as it is called). No `node:` builtin, no
  `effect/process`, `@effect/platform-node` or `openapi-fetch`, and no global
  that touches the machine (`process`, `fetch`, `WebSocket`, timers). It may
  name `@consola/runner-protocol`.
  `safeReason` is its one way to put a reader's refusal in a log line: control
  characters out, at most 200 characters.
- `src/adapters/` is what touches the outside: the sandboxes
  (`sandboxSessions.ts`), the client of the cell's runner routes
  (`cellApi.ts`), the work over the pool (`work.ts`) and the records' copies,
  each sent by a sender of its own over the cell's record calls
  (`recordCopies.ts`). It may import
  `core/`, `@consola/runner-protocol` and `@consola/sandbox`.
  `cellApi.ts` is an `openapi-fetch` client typed by `adapters/api/apiContract.ts`,
  generated by `pnpm --filter @consola/runner api:generate` from cloud-api's
  `openapi.json` filtered to the paths under `/api/runner/` and the schemas they
  reach (never edited by hand; `apiContract.test.ts` fails while it is stale).
  Every 2xx body is read again with the protocol's reader, a refusal is
  `CellUnreachable` marked `unreadable`, with the field the reason named
  (`fieldOfReason`), and logged through `safeReason`; a body that is empty or
  no JSON (a proxy's, say) is no answer the cell gave, so it is never
  `unreadable`: the cell is unreachable, and the call tried again; a call
  with no answer is logged with what `fetch` threw as `err`; a 409 `lease_taken` is
  `'taken'`, a 410 `'ended'`, a 409 `lease_lost` `'lost'`, a give-up's 404 or
  405 `'unknown'` (a cell older than the call, with no route for it), and any
  other status, a network failure or a timeout is `CellUnreachable`, which the
  caller tries again, unless it is `refused` (a 400 or a 413: the cell read
  the call and refused it, and the same call is answered the same). No line
  holds the token. `work.ts` calls it: the long poll, the claims (each beside the poll,
  taking a slot, made again at its number for a lease term), each held lease's
  keeper (its renewals and its release) and the update sender (`makeWork`,
  `makeUpdateSender`, over one `LeaseBook`); a refused update is dropped, a
  refused end counts as taken, a refused release abandons its session and a
  refused claim is given up. An answer the reader refused is never waited out
  as if the cell were away, since the cell would answer the same: a start's
  claim is given up at once and the cell told why (`giveUp`, the protocol's "A claim
  given up": `claim_unreadable` and the field, made again while the cell does
  not answer, for a lease term, else its lease runs out at the cell; a cell
  older than the call, `unknown`, is told once and never again, logged once,
  and its lease runs out there, so its sweep ends the session `runner_lost`
  as before the call was made). A takeover's claim is never given up, since
  its session ran before it and `claim_unreadable` says nothing ran: it is
  logged, claimed no more, and its lease left to run out at the cell, whose
  sweep offers the session again or ends it `runner_lost`. A
  renewal's landed at the cell, and a stop still comes by the long poll (a
  `stop` work), so what the runner misses is the renewal's expiry and any
  fresh git token in it: it is logged once per session, naming the field
  alone, and the renewals go on. The session fails (`SandboxSessions.fail`,
  `RENEWAL_UNREADABLE`, in the runner's own words, once) only once the git
  token it holds (its claim's, or the last a renewal brought) is within
  `GIT_TOKEN_MARGIN_MS` (a lease term) of running out while a renewal that
  could not be read may have carried the fresh one, that is, with no token
  read since it: the cell brings no other until that one nears its end, and
  git would be refused with no word of why. A reader that refuses the whole
  answer loses the token in it whatever field it named first, so the field
  decides nothing. A session with no token never fails for it, and one that
  fails has its lease renewed and let go as any ended session's. While the
  cell is away a session holds at most `UPDATES_HELD_MAX` (32) updates that
  are not its end; past it the oldest title or report goes (the next replaces
  it), else the oldest of the rest, never an end, with one line per session
  per outage. A keeper renews a third
  of the way to the expiry the cell answered, never sooner than a second
  (`RENEW_RETRY_MIN_MS`), and logs once per lease an expiry already past by the
  runner's clock: it renews from the expiry the cell answers, so the runner's
  clock must be kept in time (NTP). It lets the lease go only once the
  session's end is taken, its path in `sandboxSessions.ts` is over
  (`SandboxSessions.settled`: its command's last line read and its record
  ended, or it never started or was let go, since an end can be said while the
  command still runs) and its record's copy is over, so the session's secrets
  are held until nothing more of it is read. A session whose path ended saying
  no end (`SandboxSessions.endsUnsaid`) is let go another way: a takeover that
  could not run (`release`) is released at once, so the cell ends it, and one
  the runner left as it stops (`leave`) is forgotten with no call, so its lease
  runs out at the cell. A call answered `lost` marks the lease it carried lost
  (`LeaseBook.lose`, by the lease's number: a runner can lose a session and
  claim it again as a takeover, and a late `lost` for the lease before leaves
  the one it holds now). `recordCopies.ts` calls its
  `batch` and `seal` ("Copying a session's record out"). `sandboxSessions.ts`
  runs each claimed session ("A session's sandbox", below), and says its
  updates through the update sender.
- `src/main.ts` is the bin: it listens for SIGTERM and SIGINT, then imports
  `bin.ts` and calls its `main` (a signal that comes while it loads ends it
  with exit 0). It takes its own listeners off only once `main` has put the
  program's on: the runner loads without the event loop turning, so a signal
  that came meanwhile is still waiting, and Node drops a waiting signal when
  the last listener of it goes (`bin.test.ts`, a SIGTERM 400 ms after the
  spawn). It imports no package and nothing else.
- `src/bin.ts` is the only wiring: it parses the command line and the
  environment, makes the runner's one log ("Logging", below), makes the
  adapters in one scope ("The command", below) and hands them a sandbox
  provider. It alone names `@consola/logging` (tests read what was logged
  with `@consola/logging/testing`, which no other file loads), and alone
  names `@consola/sandbox/e2b`, and
  loads it only when production's provider is made, with a dynamic
  `import()`, so a runner on another provider (the tests' local sandboxes)
  never loads E2B's SDK (`boundary.test.ts`).
- `src/testing/` is what tests share: `localProvider.ts` (a `SandboxProvider`
  whose sandboxes are a folder and processes of a session host, its ports
  `http://127.0.0.1:<port>`; with a root, `<root>/<id>/` with its record,
  `localSandboxRecord.ts`, so another runner process takes one over: "The
  provider", below), `localRunner.ts` (the runner command over it),
  `standInCell.ts` (the cell's eight runner routes on loopback, answered
  as cloud-api answers them, every call read with the protocol's readers and
  kept, a call without the pool's token refused; it offers the starts and
  stops a test queues, and acknowledges every batch and seal),
  `standInHost.ts` (the session host a local sandbox runs unless a test
  names another: it prints `ready`, answers every request and runs no agent;
  it takes `--follow-socket` but listens on no socket, so nothing follows it;
  with `--record` it prints a record too, `standInRecord.ts`'s: a short
  thread's stored events in the wire's JSON, spelled out since the runner
  imports no conversation package, so a client can read them; with
  `--record-thread <id>` one whose head names another thread, as an agent
  could), `gitTokens.ts` (`madeUpGitToken`: a made-up token in the shape of
  GitHub's stateless installation tokens, 520 characters, for every test that
  hands out, writes or scrubs one) and `recordModules.ts` (above). No other
  ring reaches it, so only
  `*.test.ts` files, a test's `node` and `scripts/agent-run-smoke.ts`, which
  plays the cell with `standInCell.ts`, use it; it may reach `bin.ts` to run
  its command.

  `@consola/cloud-session-e2e`'s test (`packages/cloud-session-e2e`, a cloud
  session end to end against the built cloud app) uses it too, by path: it
  imports `localProvider.ts` (`RUNNER_SECRET_VARIABLES` and `NO_LONGER_READ`,
  which it re-exports from `core/runnerDecisions.ts`, so no secret of the
  developer's shell, and no variable the runner no longer reads, reaches the
  runner; `STAND_IN_HOST`; `LOCAL_SANDBOX_ENV_FILE`, to read what a
  session's sandbox was given, which it asks for with
  `CONSOLA_TEST_RECORD_SANDBOX_ENV=1`; and `SANDBOX_RECORD_FILE` with
  `LocalSandboxRecord`, to find a sandbox on its root and the process groups
  its teardown kills) and `standInRecord.ts`, and spawns
  `localRunner.ts` with node (`--api-url http://127.0.0.1:<port>`, the built
  cloud app's address, with `CONSOLA_RUNNER_SECRET` alone of the runner's
  variables, since a session's model key and git token come with its claim)
  with `CONSOLA_TEST_SESSION_HOST` naming `@consola/host`'s
  `src/testing/replaySession.ts` and its fixture, so its sandboxes run the real
  host over a replayed Claude, or, for its record's case, the stand-in with
  `--record`, whose record it reads back through `@consola/conversation-client`
  as a page does. Its takeover's cases start two runners on one root
  (`CONSOLA_TEST_SANDBOX_ROOT`), each with a `TMPDIR` of its own, the follow
  script running `@consola/host`'s `src/session/main.ts`
  (`CONSOLA_TEST_FOLLOW_HOST`), or not on the template for the second runner
  of one case (`CONSOLA_TEST_FOLLOW=missing`). Run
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
consola-runner --api-url <https://… | http://127.0.0.1:<port>> [--runner-id <id>] [--slots <n, default 10>]
  [--harnesses <claude,codex: the default>] [--idle-minutes <n, default 10; the session hosts'>]
  [--max-session-minutes <n, default 480>]
```

`src/main.ts` is the package's `consola-runner` bin, run by Node 26 straight
from source (type stripping; no build step). It takes no command word: the
host's `runner` is gone, and a leftover one is an unexpected argument. A pool
runner calls the cloud API over HTTPS (`--api-url`, the API's origin: `https:`,
or `http:` to loopback, with no user info, path, query or fragment,
`apiUrlProblem`; a `ws:` or `wss:` address is refused in words saying the
runner now takes the API's address, which is what `--cell-url` was).

`runRunner` makes, in one scope and in this order, the lease book
(`LeaseBook`, under the runner's id), the cell's client (`makeCellApi`, the
pool's secret as its bearer), the update sender (`makeUpdateSender`), the
records' copies (`makeRecordCopier`), the sessions' sandboxes
(`makeSandboxSessions`) and the work (`makeWork`), each taking what came
before it, then runs the work's long poll and the copies' batches for its
life, the copies watched: a defect in either ends the runner, its stop first
(`runUntilStopped`). It logs one line as it starts (its id, slots, harnesses and template,
and the API's origin; never a secret), and every line after it scrubbed of
the secrets it holds then ("Logging", below). It takes over the
sessions whose runner went away (`takeovers: true`: its poll says so), as
"Taking a session over" says.

- **Flags.** `--runner-id` is optional: the protocol's `isRunnerId`, else a
  usage error; without it the runner calls itself `runner-<12 hex>`, made in
  `bin.ts` from `crypto.randomUUID`. It need not stay the same across
  restarts: the lease decides who seals a session's record, not the runner's
  name ("Copying a session's record out"). `--slots` is a whole number from 1
  to `RUNNER_SLOTS_MAX` (default 10). `--harnesses` is a comma-separated list
  of known harnesses (`isHarness`), each once, at least one (default
  `claude,codex`): the runner offers them whatever its environment holds, since
  a session's model key comes with its claim.
- **Environment.** `CONSOLA_RUNNER_SECRET` (the pool's secret, sent only in a
  header; printable characters with no space) and `E2B_API_KEY`, the key of
  the E2B account its sandboxes run on ("The provider"); these two are
  `RUNNER_SECRET_VARIABLES`. `CONSOLA_SESSION_TEMPLATE` (optional, no
  secret; `sessionTemplateFrom`, `^[a-z0-9][a-z0-9-]{0,62}$`, a start failure
  otherwise) names the template to start sessions from instead of
  `consola-session`, and the host's `template:build` builds under the same
  name: a branch
  can build `consola-session-<branch>` while another runner keeps the real one.
  The runner holds no workspace's credential: a model key (the workspace's, in
  Settings › Model keys) and a git token come with each session's claim.
- **Variables it no longer reads** (`NO_LONGER_READ`):
  `CONSOLA_RUNNER_REPOSITORIES`, `GIT_TOKEN`, `GH_TOKEN`, `ANTHROPIC_API_KEY`
  and `OPENAI_API_KEY`. Each is looked at for presence alone (never its
  value), and one that is set gets a warning naming it and saying it is no
  longer read, logged as soon as the flags parse, before any start failure is
  decided.
- **Start failures**: an error line on stderr saying why, exit 1, nothing on
  stdout. A bad flag (the line carries the usage as `usage`), an `--api-url`
  that is not `https:` or
  `http:` to loopback or carries user info, a path, a query or a fragment (it
  is logged; `apiUrlProblem`, which never quotes an address with user info),
  no secret, a template name that is none, and no sandbox provider (no
  `E2B_API_KEY`). No message quotes a secret.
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
  `localProvider.test.ts`). Only when a test asks for it (`recordEnvForTests`,
  which `localRunner.ts` sets from `CONSOLA_TEST_RECORD_SANDBOX_ENV=1`, as the
  end-to-end test sets it) does it write the variables a sandbox was made with,
  its model key among them, to `LOCAL_SANDBOX_ENV_FILE` in its folder (`0600`,
  gone with the sandbox), for that test to read; never by default, since
  `scripts/agent-run-smoke.ts --runner src/testing/localRunner.ts` can hand it
  a real key. The start script gives the host `--follow-socket
  <tmpdir>/cls-<id>.sock` after its other flags (a create whose path would take
  100 bytes or more is refused, `invalid`, so a test's `TMPDIR` is short). The
  socket sits straight in the runner's `TMPDIR`, so that folder must be private
  too (`0700`, the user's own): the real host refuses a socket folder others
  may open, as Linux's `/tmp` is. Its
  sandboxes have the template's finish script too (`SESSION_FINISH_ARGV`:
  SIGTERM to the session's host, whichever process started it, 1 when none
  runs), its follow script (`SESSION_FOLLOW_ARGV`: the follow host a test
  names, `followHost`, from `CONSOLA_TEST_FOLLOW_HOST`, a JSON array of node's
  arguments before `follow --socket <that path>`, with the sandbox's variables
  and the command's `CONSOLA_FOLLOW_FROM`; with none named, or with
  `CONSOLA_TEST_FOLLOW=missing`, `followMissingForTests`, it exits 127, `not
  found`, as a template made before it), `mv -f FROM TO` within the sandbox's
  folder (how a git token is put in place; any other command but these exits
  127). Every command is a process group of its own (`detached`), which
  outlives the runner that started it, as a sandbox's commands do. A released
  command (`release`) runs on: its pipes close in the runner (the host's next
  write fails with EPIPE, which it outlives), its listeners hear nothing more
  and its `wait` never settles. A sandbox's stop marks it stopped, sends each
  group SIGTERM, but a host asked to finish, or, with
  `CONSOLA_TEST_SANDBOX_STOP=kills` (`stopKillsForTests`), SIGKILL to all of it,
  as E2B's stop destroys a sandbox, and waits for every group to end. Its ids
  are `local-` and 8 hex digits, at random, which the protocol's
  `isSandboxId` reads. With `CONSOLA_TEST_SANDBOX_ROOT` (`root`) each sandbox is
  `<root>/<id>/` with its record, `SANDBOX_RECORD_FILE` (`sandbox.json`,
  written whole by a rename, `0600` in a folder made `0700`, gone with the
  sandbox): its id, folder, variables (the model key among them), follow
  socket's path, whether it stopped, the session host's pid, whether the host
  was asked to finish, and the pid of each command started in it that was not
  seen to end, whichever process started it. So a runner in another process
  on the same root attaches to it by its id (`attach`, `not-found` once it
  stopped), runs commands in it and stops it by its id, ending every recorded
  group. Without a root a sandbox is a temporary folder of its own and its
  record is in the provider's memory: no variable of it is written unless a
  test asks (`recordEnvForTests`).
- **A session's sandbox** (`adapters/sandboxSessions.ts`). Each session the
  work claims (`work.ts`) is started from its claim (the protocol's
  `SessionClaim`): its start, the workspace's model key and, with a repository,
  a git token. A claim for a harness the runner does not run is `failed`, with
  no sandbox (`harnessRefusal`; the work fails one before it starts anything).
  Otherwise the sandbox is created from the template
  `consola-session` (or `CONSOLA_SESSION_TEMPLATE`'s, both read with
  `@consola/runner-protocol`'s `readSessionTemplate`, as the host's
  `template:build` reads them) with `CONSOLA_SESSION_ID`, `CONSOLA_HARNESS`,
  `CONSOLA_REPOSITORY`, `CONSOLA_PASS_PUBLIC_KEY`,
  `CONSOLA_SESSION_IDLE_MINUTES`, the claim's model key under its harness's
  variable alone and, with a repository, `CONSOLA_GIT_TOKEN_FILE`
  (`/workspace/.consola/git-token`, `GIT_TOKEN_FILE`, which the template's git
  helper reads each time; an agent run's also gets `CONSOLA_GH_TOKEN_FILE`, the
  same path, for `gh`; `sandboxEnvFor`, which never gives a token itself: no
  `GIT_TOKEN`, no `GH_TOKEN`). Right after `create`, before anything else is
  said about the session, the runner says an update with no change but the
  sandbox's id (`UpdateCall.sandboxId`), so a runner that takes the session over
  can find it. With a repository, before the start script runs (beside an agent
  run's files, after them), the claim's token is written to
  `GIT_TOKEN_NEXT_FILE` (`…/git-token.next`) with the provider's `writeFile`,
  then moved over the token's file by `mv -f` (`GIT_TOKEN_MOVE_ARGV`, an
  argument list naming the two paths and no token), all within
  `SANDBOX_CALL_TIMEOUT`: the token is never in a variable or on a command
  line. A write that fails, or a move that exits non-zero, fails the session
  (`The session's git token could not be written into the sandbox: …`) and
  stops its sandbox, like a failed `create`. A fresh token the work hands in
  (`writeGitToken`, from a renewal) is written the same way, one write at a
  time per session, each writing the newest the session holds, so the newest
  lands last; one that fails is logged, never quoted. Then the runner runs
  `consola-session-start`, its output only
  listened to (`keepOutput: false`). It is created locked, with no
  `publicPorts`: every port the sandbox listens on (a dev server the person
  approves included) needs the provider's credential, which no browser holds.
  The runner reports it with the host's address (`hostHeaders`), the cell keeps
  it sealed, and the session gateway (`apps/session-gateway`) adds it to the
  browser's requests once it has checked their pass. So a chat that does not
  go through the gateway reaches nothing. A second start for a session held is
  ignored; a start once the runner is stopping is `failed`, with no sandbox,
  since nothing would stop it. Every update is said through the work's update
  sender (`say`, `makeUpdateSender`), scrubbed first.
  - **Around a start.** The work forks a session's start, so its stop, its
    abandon and a fresh token can come before the start began or while it
    runs. A stop before it makes no sandbox, and the session is `failed`
    (`The session was stopped before it was ready.`); a stop while the
    sandbox is being made stops it once made (its id said first), and before
    `ready` is `failed` the same way. A token before the sandbox is made is
    kept, and the start writes the newest it holds instead of its claim's. An
    abandon before the start makes it do nothing. The runner remembers the
    sessions whose path here is over (and what was asked about one whose start
    has not begun) up to `REMEMBERED_SESSIONS_MAX` each, so an ask that comes
    after a session's end is for nothing.
  - **Let go** (`abandon`: the session's lease is another runner's). The
    runner stops reading it (every later stdout and stderr chunk of its
    command is ignored, so nothing more reaches its record's copy or the
    cell), stops renewing its sandbox's lifetime, drops its record's copy
    with no word to the cell and no seal (`RecordCopier.drop`), says no end,
    lets go of its command (`RunningCommand.release`, the start script's or a
    takeover's follow, one still starting once it has; best effort, within
    `SANDBOX_CALL_TIMEOUT`), never killing it, and never stops its sandbox or
    asks its provider anything more: a call already under way (a create, a
    file's write) runs on, but nothing follows it (a sandbox still being made
    is left running once made; a token being written is not moved into place,
    and one waiting behind it is not written; no further batch of an agent
    run's files is written), and the cell's stop reaches it no more. It
    returns once the session's path here is over.
- **A session with no repository** (a `session.start` that leaves
  `repository` out: an agent run of a factory that names none; its claim
  brings no git token). Its sandbox gets no `CONSOLA_REPOSITORY`, neither
  `CONSOLA_GIT_TOKEN_FILE` nor `CONSOLA_GH_TOKEN_FILE` (`sandboxEnvFor`), and
  no token file is written, nor a fresh token, so its agents can push nowhere;
  the start script clones nothing and leaves `/workspace/repo` empty, where the
  host works. An agent run's files still go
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
  stdout arrives in chunks, `HostLineBuffer` makes them lines). `ready` exposes
  the port it names (never a fixed 7420) and says
  `{ status: 'running', hostUrl, hostHeaders }` with the provider's address,
  once it is an origin the cell takes (`isHostUrl`), and the headers a request
  there needs (`exposePort`'s `headers`: a locked sandbox's credential, empty
  for public ports, checked by `isHostHeaders`, logged nowhere, and held among
  the secrets every line is scrubbed of while its session is held), which the cell
  keeps sealed and its callers add; an address or headers that cannot be had
  fail the session and stop its sandbox. `title` says the title, and
  `agent-run` the run's report (`agentRun`, below).
  `sandbox-link` (the protocol's "Sandbox links") exposes the
  port it names, judged as the line is read (`sandboxLinkRefusal`): only after
  `ready` and before the session's end, never the host's own port, never one
  the sandbox provider's own services hold (its `Sandboxes.reservedPorts`, and
  the protocol's `SANDBOX_PROVIDER_PORTS`, which `bin.test.ts` holds E2B's
  within: a link to E2B's daemon would hand over the whole sandbox), each port
  once and `SANDBOX_LINKS_PER_SESSION_MAX` at most; the provider's call then
  runs on a fiber of its own, within `SANDBOX_CALL_TIMEOUT`, so the lines
  behind it go on being read. It says `{ link: { port, url, headers, endsBy } }`
  (`endsBy` the lifetime cap, in seconds); a port that cannot be exposed, or at
  an address or with headers the cell does not take, is logged by its number,
  never the session's failure. It names no one: who may open a link is the
  cell's to say. The start script's `clone-failed` says `failed` with its
  message, and is read only before `ready` (the script prints it before the
  host runs). `status`, `dev-pass`, the host's `exit` and anything unreadable
  say nothing, and the record's lines go to that session's own copy instead
  ("Copying a session's record out", below), where a line that starts a
  record line and cannot be read ends what the copy takes. Once a session's
  end is said, a later `ready` exposes nothing. A record line (one that starts
  `{"type":"record-`, `RECORD_LINE_START`, as the host writes one: `type` its
  first key) is read up to `CONVERSATION_RECORD_LINE_MAX_BYTES`
  (`MAX_LINE_BYTES`, a batch's limit less 64 KiB), and any other line up to
  64 KiB (`MAX_OTHER_LINE_BYTES`), each counted in bytes of UTF-8 as the pipe
  carries them, never in UTF-16 code units; a longer one is dropped whole (a
  record line dropped so is said where it came, `TOO_LONG_RECORD_LINE`, and
  its session's copy takes nothing after it).
  A line is kept in the pieces it came in and joined once, at its newline, and
  its kind is decided once its first 16 characters have come, so a long line
  in small chunks costs its length, never its square: a record line of
  megabytes read again at every 512 B chunk held the runner, its polls and
  renewals and every other session's lines, for seconds.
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
    and `CONSOLA_CHECKOUT_SHA` when the run names a `checkout`, and, when the run
    has a repository, `CONSOLA_GH_TOKEN_FILE`, the git token's file, which the
    template's `gh` wrapper reads at every call, so `gh` acts as the token's user
    with the newest token (never `GH_TOKEN`).
  - Once the sandbox is made and before its start script runs, the runner writes
    each of the run's `files` at `/workspace/factory/<path>`
    (`AGENT_RUN_FACTORY_DIR`) and the whole run as JSON at `AGENT_RUN_FILE`
    (`agentRunFilesFor`, eight at a time), all within `SANDBOX_CALL_TIMEOUT`, and
    then, with a repository, the git token's file ("A session's sandbox"). A
    write that fails or takes longer fails the session, naming the file, and
    stops its sandbox, like a failed `create`.
  - **Its relay tokens** (a run whose agents name MCP servers, `AgentRun.relay`):
    one for each agent that names one. `AGENT_RUN_FILE` holds the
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
    left out).
  - `scripts/agent-run-smoke.ts` plays the cell for one run against the real
    runner, from the repository's root: `node --env-file=apps/runner/.env
    apps/runner/scripts/agent-run-smoke.ts --repository <owner/name> --agent-run
    <file.json> [--harness claude] [--timeout-minutes 45]`. Its cell is
    `testing/standInCell.ts` on loopback, which the runner reaches with
    `--api-url`; the session's claim brings the harness's key
    (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`) and a git token (`GIT_TOKEN`),
    which the tool reads from its own environment (lines of that `.env` the
    runner never reads) and keeps out of the runner's. It prints each update
    as a line, the run's summary at its end, and, for a client to watch the
    chat with, the host's `ws:` address, the session's id and a fresh pass
    every four minutes (and on SIGUSR1); it has the cell stop the session,
    stops the runner, and exits 0 only for `done`.
- **What an end becomes** (`updateForExit`), said once, through the work's
  update sender, which sends it until the cell takes it. Before `ready`, every
  end is `failed`, never `stopped` (the cell keeps a starting session starting on
  a `stopped`): the cell's stop is `The session was stopped before it was
  ready.` (`STOPPED_BEFORE_READY`), and a non-zero exit carries the last line on
  stderr. After it, the cell's stop, the host's own exit (its `exit` line) and
  the runner's stop (the lifetime cap) are `stopped`; a non-zero exit is `failed` with the last line
  on stderr; a signal from elsewhere is `failed` ("The session's sandbox
  ended."), and so is exit 0 with no `exit` line, since the host ends that way
  only when something in the sandbox stopped it. A provider's failure (quota, a
  missing template's `not-found`) is `failed` with its message. So is a command
  whose handle fails (E2B's on a stream reset, while the sandbox runs on): an
  end of unknown cause, so once its sandbox's id was said, ready or not, the
  sandbox is stopped then only once the cell took that end, as after a
  takeover's follow ends ("Taking a session over"): a runner whose network went
  away is the one whose session another runner takes over.
- **A ready host finishes first.** Before the runner stops a ready session's
  sandbox for the cell's stop or the lifetime cap, it asks the host to finish
  (`finishHost`): it runs the template's finish script (`SESSION_FINISH_ARGV`,
  `consola-session-finish`), which sends the host SIGTERM, on which the host
  prints its record's `record-done` as it stops. It then waits for that line,
  the command's end or `HOST_FINISH_GRACE` (15 s, the host's own forced exit, so
  a `record-done` the host prints at all comes in time, a slow reader's too: its
  catch-up and its last writes take about 12 s), whichever comes first, and stops
  the sandbox. Nothing waits for `record-done` longer (two followers at once, a
  takeover racing the session's end: the record then seals `unfinished`). A
  finish script that is not there (a template built before it: exit 127) or
  finds no host (exit 1) is logged and waited for not at all. A session that
  failed, and one the backstop after an `exit` line stops (`exit-line`: its host
  is ending by itself), are stopped without one. A host that said `exit` and is
  stopped another way (the cell, the cap) is asked all the same: it printed
  `record-done` before its `exit` line, so the wait ends at once. The lifetime
  stop begins `SANDBOX_STOP_TIMEOUT` and `HOST_FINISH_GRACE` before the cap
  (45 s), so both are over by it.
- **Backstops.** The sandbox is stopped whenever its session ends: when its
  command ends, and at once when the session fails while its command runs on
  (a failed clone, a port that cannot be exposed), since once its end is taken
  the work lets its lease go, and nothing could ask for that stop. Three
  sessions the runner never stops the sandbox of: one let go (`abandon`), one
  left as the runner stops ("Stopping", below), and a takeover that could not
  run ("Taking a session over"), each said no end of. The runner also stops it
  on the cell's stop (a `stop` its long poll answers, or a renewal's `stop`),
  `EXIT_LINE_GRACE` (30 s, over the host's 15 s shutdown grace) after the
  host's `exit` line, and at the lifetime cap (`--max-session-minutes`). Its
  stop for the cap comes `SANDBOX_STOP_TIMEOUT` and `HOST_FINISH_GRACE` (30 s
  and 15 s) before it (halfway to a cap under 90 s; `lifetimeStopAfterMs`):
  the provider stops the sandbox at the cap, or up to a
  second before it, and were it first the session's command would end before
  the runner's stop, and read as a sandbox that ended by itself (`failed`). So
  the runner's stop is asked first, and over by the cap, and the session is
  `stopped` (`sandboxSessions.test.ts`, a provider whose sandboxes end in real
  time at their lifetime). A sandbox's stop is asked once per
  session, and a stop that fails is asked again (`STOP_ATTEMPTS`, 3, after
  0.5 s then 1 s), each failure logged with its reason; all of it within
  `SANDBOX_STOP_TIMEOUT` (30 s), and the wait for a stopped sandbox's command
  within `STOPPED_COMMAND_WAIT` (10 s). Past either bound, it is logged and the
  session's end is said anyway.
- **A provider's calls are bounded.** `create`, `start` and `exposePort` (E2B
  makes network calls for each) fail the session past `SANDBOX_CALL_TIMEOUT`
  (60 s): `The sandbox was not made within 60 s.`, `… did not start the
  session …`, `… did not expose the session's port …`, and the sandbox, if
  there is one, is stopped. A provider cannot be told to give up a call, so a
  sandbox made after its create timed out is stopped as it arrives (logged).
  These bounds are not the shutdown's: a call still pending when the runner
  stops can outlast the grace, and the forced exit is what ends that.
- **Stopping.** SIGTERM or SIGINT interrupts the runner, and a failure ends
  it; either way it stops in this order, while its scope, and with it every
  keeper, sender and copy it waits on, is still open:
  1. It arms the forced exit (`RunnerStopping`, below).
  2. It takes no more work (`stopTakingWork`): no poll, and no claim; a claim
     already under way goes on, since the cell may have granted it: a start it
     brings is failed with no sandbox, and a takeover it brings is left as
     the others are.
  3. It leaves every session it holds for another runner to take over
     (`leaveAll`): each is read no more, its command let go of (`release`,
     never killed, all of it by `LEAVE_TIMEOUT`, 5 s, from the moment it
     began), its sandbox's lifetime renewed no more and its record's copy
     dropped with no seal; no end is said, no sandbox stopped and no lease
     released. A copy that holds its seal (sealed at a line it could not
     read, or its session's end said and its copy ended) is the exception:
     its seal goes on under the lease (`RecordCopier.leave`), so the cell
     holds it sealed and no takeover resumes a copy that is not whole. A
     left session whose end was not said is renewed by its keeper no more,
     which forgets its lease with no call once any such seal is answered
     (`endsUnsaid`: `leave`), so the lease runs out at the cell, whose sweep
     offers the session for takeover (`apps/cloud-api/AGENTS.md`, "The runner
     pool"). One whose end was said is not left so: its keeper renews its
     lease, and lets it go once its end is taken and its seal answered (step
     4). A
     create still under way is left to finish, and the sandbox it makes is
     stopped once made: its id was never said, so no runner could take it
     over. A session asked to stop, or past its cap, while the runner runs is
     still stopped as before ("A ready host finishes first").
  4. It waits for the leases still held to be let go (`allReleased`): those of
     sessions that had ended, each once its end is taken and its record's seal
     answered, and those of left sessions whose seal goes on, each once it is
     answered, until `SHUTDOWN_RELEASE_BY` (13 s, `bin.ts`) after it began to
     stop. A lease still held then is logged by its session's id and left to
     the cell's sweep, which ends the session and seals what the cell holds
     `unfinished` once the lease runs out.
  5. Its scope closes, which ends every call still under way, and the process
     exits: 0 after a signal (its leases let go, or left to the sweep), 1 after
     a failure, with an error line saying what failed (`RunnerFailed`, its
     words scrubbed of every secret it held as it failed, since its stop
     forgets a session's; the line scrubbed again of the pool's secret and the
     E2B key; a failure outside the work and its copies logged as its cause,
     `err`).
- **The forced exit.** However the runner begins to stop (a signal or a
  failure), it first arms it (`RunnerStopping`, which `runRunnerProcess`
  provides), the backstop should stopping still hang: past `SHUTDOWN_GRACE`
  (15 s) it logs the error "the runner did not stop in time." and exits 1.
  Nothing the
  runner waits on as it stops is unbounded now, so `bin.test.ts` runs
  `runRunnerProcess` around a program whose stop never ends to see it.
- **Secrets.** It never logs its environment. The runner's own secret
  variables are one list, `RUNNER_SECRET_VARIABLES` (`core/runnerDecisions.ts`):
  `CONSOLA_RUNNER_SECRET` and `E2B_API_KEY`; `bin.test.ts` fails on a
  secret-named variable the runner's source reads for its value that the list
  lacks. What it scrubs is a `SessionSecrets` (`core/sessionSecrets.ts`): those
  two from the start, and each held session's model key and git tokens, added at
  its claim (a takeover's as a start's, and a token a renewal rotated in too, so
  the old one stays scrubbed) and forgotten at its release or abandon, which
  waits for the session's last line to be read (`settled`), so a key or token is
  taken out of every log line, update and record line from the claim that
  brought it until the session is released. A session's sandbox headers (its
  ports' credential, `hostHeaders` and a link's `headers`) join the set as the
  runner has them, for every log line. The runner's log is scrubbed of the
  set's values by `@consola/logging` ("Logging", below). Every update is
  scrubbed of them by the runner itself (`scrubSecrets`, as they are and
  URL-encoded, each made the protocol's `REDACTED`, as the start script makes
  the git token), errors and titles before they are bounded to 1000
  characters, an agent run's report
  before it is bounded to the protocol's caps (`scrubUpdate`), a
  command's stderr as it arrives, before its tail is cut (`StderrTail` holds back
  what may start a secret split across chunks), and what a record line carries
  (its head, each event, each app document's entry) before the copy holds it,
  in every string and key (`JsonScrubber`, below). `StderrTail` and
  `JsonScrubber` follow the set, and work their forms out again only when its
  `version()` moves. `hostUrl` is the provider's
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
- **Logging.** The runner's log is one `@consola/logging` logger
  (`runnerLog`; `packages/logging/AGENTS.md`), made by `main` over the
  one `SessionSecrets` it hands `parseRunnerArgs`, so every line is scrubbed
  of what the set holds as it is written: the pool's secret and the E2B key
  for good, and each held session's key, tokens and sandbox headers. Each
  line is one JSON object on stderr, naming the service `runner`, never on
  stdout. It is written to fd 2 synchronously (`writeStderr`, `writeSync`, a
  full pipe waited on a millisecond at a time for a second at most), so a
  line said just before `process.exit` (a start failure, the forced exit, a
  failure's message) is never lost. The adapters take the port (`core/log.ts`)
  and never scrub a line themselves. A line is `info` for what happened as
  intended (a start, a sandbox made, a session ended or released), `warn` for
  handled trouble (a refusal, a call the cell did not answer, a sandbox that
  did not stop, a copy dropped, a line left out), and `error` for a defect a
  session's path caught, a start failure and the runner's own failure. A site
  that holds a session's id logs it as `sessionId`, a link's port as `port`,
  and a caught error as `err`: what `fetch` threw for a call with no answer
  (`CellUnreachable.cause`), what a sandbox provider threw
  (`SandboxCallFailed.cause`), and a defect. The record copies' own lines
  (`RecordStep.log`) are warnings that name their session in their words.

## Copying a session's record out

A cloud session's conversation lives in its sandbox's memory, and the sandbox
stops. Its host prints the session's record on stdout as lines, and the
runner copies it out to the cell in numbered batches and seals it when the
session ends; the cell keeps it and serves it back
(`apps/cloud-api/AGENTS.md`, "An ended session's record"). The rule is the
protocol's (`packages/runner-protocol/AGENTS.md`, "Copying a record out"),
which is authoritative; this is the runner's side of it. The decisions are
`core/recordCopies.ts` (`RecordCopies`, handed the time, answering what to
send and log), the sends `adapters/recordCopies.ts` (`makeRecordCopier`, made
in the runner's scope: a sender for each copy with something to send, and
`run`, which builds the batches whose first line waited every `RECORD_TICK`,
250 ms, for the runner's life).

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
  its conversation, and the record is kept by the cell for good. The secrets
  are the runner's `SessionSecrets`, which the copies follow as they change:
  a session's model key and git token from its claim, and a token a renewal
  rotated in, are taken out of every line read after they came.
- **A document's chunks are never changed**: the cell checks a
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
  next batch, and a batch is built `RECORD_BATCH_WAIT_MS` (1 s) after its first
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
- **A record line it cannot read ends what the copy takes.** A line that
  starts a record line (`RECORD_LINE_START`) and is longer than
  `MAX_LINE_BYTES` (`HostLineBuffer.read` says where it dropped one,
  `TOO_LONG_RECORD_LINE`), is not JSON, or is one the protocol's reader
  refuses (`recordLineProblem`) is never skipped: its session's copy takes
  nothing more of its record, `record-done` included, and is sealed
  `copy-fell-behind` at once (`RecordCopier.broken`), logged once with the
  session's id and the reason through `safeReason`: what was built before it
  goes, then the seal, its `endedAt` the break's, rather than at the session's
  end. Skipping it would let the lines after it, and a `record-done` whose
  counts happen to match what was taken, seal a record whole that misses what
  nobody could read; and sealing it at once has the cell hold it sealed, so a
  takeover's claim carries no copy to resume (`copy: null`): a runner that takes
  a session over cannot see a gap, so a copy that is not whole is never resumed.
  The copy stays until its session ends, so its later lines start none. A line
  that does not start a record line is not judged: the start script and the
  agent print what they like.
- **The seal.** When the session ends, once every line of its command is read
  (whatever ended it: the cell's stop, the host's idle exit, the lifetime cap,
  a crash; the cell's stop and the lifetime cap ask a ready host to finish
  first, so its `record-done` is among those lines), the
  pending batch is built, then `record.seal` with the runner's end: `endedAt`
  now, and `cutOff` from `cutOffForHostCopy(done, taken)` (no `record-done` is
  `unfinished`; counts other than the lines taken are `copy-fell-behind`),
  or `too-large` when the runner cut the copy (a copy whose record line could
  not be read was sealed at the break already). E2B drops output a reader too
  slow to take it, so
  the counts' check is what tells a record that lost lines from a whole one.
  A session whose host printed no head has no record, and nothing is sent.
  The runner never assembles or seals the record's contents: the cell does.
- **One message at a time, over the pool's calls.** Each copy has a sender of
  its own while it has something to send: it sends the oldest message the cell
  has not acknowledged (`RecordCopies.next`) with `CellApi.batch`
  (`POST /api/runner/sessions/{sessionId}/record/batches`) or, for the seal,
  `CellApi.seal` (`…/record/seal`), waits for the answer, and only then sends
  the next, so a copy's messages reach the cell in order and the cell never
  reads one past a gap the runner made. The copies go side by side, each in
  its own order. Every call carries the session's lease as the book holds it
  (`LeaseBook.leaseOf`). The work holds a session's lease in the book from its
  claim on, before the session starts, so a session with none there was
  released or lost: its copy is dropped, logged with its id, never left
  waiting (a record line taken for it, or its sender finding no lease;
  `RecordCopies.unleased`), and the cell seals what it holds when the lease
  goes. Every message is held, as
  the JSON it was built as, until an ack covers it, and the same text goes
  every time; pending items are held as their JSON too, and a batch's JSON is
  put together from them, never parsed and written again.
- **The cell's answer** (`apps/cloud-api/AGENTS.md`, "The runner pool") says
  what goes next (`RecordCopies.answered`, `failed`, `refused`):
  - `record.ack` of the message sent lets it go, and the next goes at once;
  - `record.resend` from the one after the message sent says the cell holds
    it: it is let go, and the next goes at once. One from the message sent
    lets nothing go: it goes again after the wait below, as after a failure
    (a resend from 2 sends 2 again). One from below the message sent asks for
    what the cell acknowledged and the runner let go, and drops the copy;
  - `record.refused`: drops the copy, logged with the cell's reason through
    `safeReason`;
  - `lost` (409 `lease_lost`): drops the copy with no word to the cell, and
    marks the lease the call carried lost (`LeaseBook.lose`, by its number),
    whose keeper then lets the session go (`work.ts`);
  - a refused call (`CellUnreachable.refused`, a 400 or a 413) drops the copy,
    logged: the same call is answered the same;
  - any other failure (no connection, a timeout, a 503, which keeps nothing,
    an answer the reader refuses) sends the same message again after
    `RECORD_RETRY_FIRST_MS` (1 s), doubling with each failure in a row up to
    `RECORD_RETRY_MAX_MS` (a minute), starting over with an answer that lets a
    message go. An answer is held to what was sent: an ack of any other
    message, and a resend from past the one after the message sent, answer
    nothing that was sent, so they count as such a failure and let nothing go.
    One past the message sent would claim what the runner never sent: an ack
    of a seal held behind the batch sent would end the copy with its seal
    never sent.
- **Given up** (dropped, logged with the session's id) at the first of: one
  message sent `CONVERSATION_RECORD_RESENDS_MAX` (60) times, the first
  included, with no answer that moves the copy (its sixtieth send failed, or an
  answer asked for it a sixtieth time; at the retries' pace, about an hour of a
  cell that does not answer, longer when calls time out); and, across every
  copy, more than `CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES` (256 MiB) held
  (unacknowledged messages and what is read and not yet batched), past which
  the oldest copies go, the one whose oldest unacknowledged message (or first
  unbatched line) came first, each logged. What it holds is a running total,
  never counted again.
- **The lease is held until the seal's ack.** `RecordCopier.done` says where a
  copy stands (`CopyState`): `copying` from its head until the cell
  acknowledges its seal, `sealed` after, `dropped` (refused, given up, lost,
  let go, its own reader's refusal, the holds' cap), and `none` for a session
  whose host printed no head. The work lets a session's lease go only once its
  end is taken, its session is `settled` and its copy is not `copying`
  (`work.ts`), so the runner holds the lease, and renews it, while the seal
  goes; a release that comes with a
  copy dropped has the cell seal what it holds `unfinished` itself. A copy
  forgotten (sealed, or
  dropped once its session ended) is remembered by its outcome, the newest
  `REMEMBERED_COPIES_MAX` (4096).
- **Let go** (`RecordCopier.drop`, from `abandon` or a takeover that could not
  run: the session's lease is another runner's, or let go for the cell to end).
  Its copy is dropped with no word to the cell and no seal, and nothing more of
  it is sent: a call already under way runs on, and its answer moves nothing.
  **Left** (`RecordCopier.leave`, from `leaveAll`) is the same, but for a copy
  that holds its seal (sealed at its break, or its session ended), which goes
  on until the cell answers it.
- **Resumed** (`RecordCopier.resume`, a takeover's). The copy goes on from the
  point where the cell's copy stands (the claim's `takeover.copy`): its next
  message is numbered the point's `held`, its batches count toward the
  record's cap from its `bytes`, and what it took from its `events` and
  `appDocuments`, so a `record-done`, which counts the record's totals, matches
  the point and what came after it. The cell holds the head, so a head that
  comes is a second one, left out. A point that holds nothing starts no copy:
  the head the follow prints starts it. A document whose chunks the point cut
  is left out by the host, and named by the cell; the runner adds nothing.
- **Known limits.** The copies live in the runner's memory: a runner that
  restarts loses them, and its leases run out; the cell's sweep then offers
  their sessions for takeover or ends them, sealing what it holds `unfinished`
  (`apps/cloud-api/AGENTS.md`, "The runner pool").

  A copy dropped while its session runs is not sealed until its session's
  lease is let go, so until then the record reads `copying` at the cell. And
  the holds' cap goes oldest first: while the cell is away, a flood of new
  copies (many sessions printing large records at once) can push out honest
  older ones.

  **A stop on E2B is graceful only through the finish script.** E2B's stop
  destroys the sandbox at once, so a host the runner did not ask to finish
  never prints `record-done`, and its record seals `unfinished` though nothing
  was lost. The runner asks first ("A ready host finishes first", above), so
  that holds only for a template built before the finish script, a host that
  takes past `HOST_FINISH_GRACE` to finish, and an end the runner did not ask
  for (a crash, the provider's own lifetime stop).

## Taking a session over

A runner that went away (a crash, a deploy's SIGTERM) leaves its sessions
running in their sandboxes. Once a session's lease runs out, the cell's sweep
offers it as a takeover to a runner whose poll says `takeovers`
(`apps/cloud-api/AGENTS.md`, "The runner pool"), and its claim carries
`takeover: { sandboxId, startedAt, copy }` (the protocol's `Takeover`). The
design is "Cloud · Design: Shared runner pools", "Leases and takeover" and
"Picking the copy up",
https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
The work holds it as it holds a start (its lease in the book, its model key and
git token among the secrets from the claim on) and hands it to
`SandboxSessions.takeOver`, which takes a start's path (`runSession`): only how
its sandbox and command are had differs (`followSandbox` where a start has
`startSandbox`).

- **Its sandbox and command.** In order, each provider's call within
  `SANDBOX_CALL_TIMEOUT`: `attach(sandboxId)`; its lifetime renewed at once
  (what is left of the cap, `SANDBOX_LEASE_SECONDS` at most), then every
  `SANDBOX_LEASE_RENEW_SECONDS`; with a repository, its claim's git token put
  over the token's file the way a fresh one is (`GIT_TOKEN_NEXT_FILE`, then
  `mv -f`); its record's copy resumed where the cell holds it
  (`RecordCopier.resume`, "Copying a session's record out"); then the
  template's follow script (`SESSION_FOLLOW_ARGV`, `consola-session-follow`)
  with `CONSOLA_FOLLOW_FROM` (`FOLLOW_FROM_VARIABLE`) the point as JSON, which
  runs `consola-host follow` at the host's follow socket
  (`packages/host/AGENTS.md`, "Following the session again"). The token
  matters: the sandbox's file holds the token the runner before wrote, which
  usually runs out first, while the cell mints a new one at every claim, a
  takeover's included, and brings a fresh one by renewal only once that one
  has under 15 minutes left. A token fresher than the claim's that came
  before the attach is written instead, and every fresh one after it as it
  comes. A write that fails is logged, never quoted, and the takeover goes on:
  the next fresh token tries again. It says no sandbox id (the cell has it).
  Known limit: the cell does not revoke the old holder's token at a takeover,
  so a line printed with it before the takeover reaches the copy unscrubbed by
  the new runner, which never held it (a cloud-api follow-up).
- **What it reads.** The follow's lines are read as a start script's: its
  `ready` (a new follower hears first where the session stands) exposes the
  port again and says `running` at the same address, with its headers, then
  logs `session <id>: taken over; its host in sandbox <sandbox> said ready`: from
  there a stop is the session's end, where before it a stop says no end
  (below); its `sandbox-link` lines expose their ports again; a `title` and an
  `agent-run` are said; and the record's lines go to the copy from the point.
  The follow prints no head when the cell holds one, and a head that comes
  anyway is left out. A `clone-failed` line is never read: no start script
  runs.
- **The follow's end is the host's.** After `ready` it ends as a start
  script's would: the rest of its lines read, the copy sealed by the runner
  (its cut-off from `record-done` and what was taken: `unfinished` with none),
  the end said (`updateForExit`) and the sandbox stopped, but only once the cell
  took that end (`untilEndTaken`, from the work's book): a follow's end is no
  proof the host ended, since a runner that took the session over from this one
  connects to the follow socket and the host hands it the lines. No second
  follow is made: an agent that connects to the follow socket cuts the runner
  off, as it could stop the host.
- **A record sealed already** (`copy: null`): it follows from
  `EMPTY_RECORD_COPY_POINT` and copies none of the record's lines, so its copy
  is `none` and its release waits for no seal.
- **Its lifetime cap counts from `startedAt`** (whole seconds since the epoch),
  as the runner before counted it. A takeover already past its stop's point is
  stopped at once, as a lifetime stop before `ready` (below).
- **One that cannot run says no end** (`cannotTakeOver`): its sandbox not
  reached (`attach` failing for any reason, `not-found` among them), its follow
  not started, its follow ending before `ready` (any exit; 127, a template made
  before the follow script, and 1, no host to follow, are named in the log
  line), or a stop before `ready`. Its copy is dropped, never sealed by the
  runner; its command is let go of; its sandbox is left as it is, but for the
  cell's stop and the lifetime cap, which stop it first; and its path ends
  with `endsUnsaid` `release`, so the work lets its lease go at once and the
  cell ends the session (`failed`, `runner_lost`) and seals what it holds
  `unfinished`. So a passing failure at the attach ends a session another
  runner might have taken over.
- **One it still holds is not claimed.** A takeover offered for a session the
  book holds, or whose path here is not over (`settled`), is ignored with a
  line, and the cell offers it again.
- **Cut off but still alive.** A runner whose session another runner took over
  hears `409 lease_lost` on its next renewal, update, batch or seal, each of
  which changes nothing at the cell; its keeper then lets the session go
  (`abandon`): its command let go of, never killed, and its sandbox never
  stopped. A takeover's follow that the new runner's ended meanwhile, or a
  command whose handle failed as its network went away (once its sandbox's id
  was said), has its end said and refused, and waits for the cell to take it
  before any stop, so the abandon comes first. Until it hears `lost`, it still
  runs its own lifetime stop at the cap; that is harmless, since the runner
  that holds the session stops it at the same moment, both counting from
  `startedAt`.
- **Lost, then claimed again.** One runner can lose a session's lease (its
  network away past the lease, say) and claim it again as a takeover. What it
  did under the old lease never acts on the new one: an update goes only under
  the lease the book held as it was said (one waiting, or answered, once the
  book holds another is dropped, with a line, and its answer takes no end of
  the new lease), a record copy's answer to a call made under the old lease
  moves nothing of the new copy, and a fresh token heard under the old lease
  is not written. And the sessions forget what the old path left
  (`SandboxSessions.claimed`, before the new keeper first looks), so the new
  lease is never let go for the old path's end, and a stop that comes before
  the takeover begins is kept for it.

## Tests

`bin.test.ts` runs `testing/localRunner.ts` against `testing/standInCell.ts`
over HTTP on loopback, with only the machine's `PATH`, home and temporary
folder of the test's environment (`MACHINE_VARIABLES`), its own temporary
folder as `TMPDIR` and the test's stand-ins, so no key or setting of the
developer's shell reaches it: the long poll with the pool's token (the cell
refuses a call without it), a start claimed at the number it was offered,
with a made-up model key and a made-up token in GitHub's stateless shape
(`madeUpGitToken`) for
`sprocket/catalog-portal`; the update naming the sandbox first, then `running`
at `http://127.0.0.1:<port>`, where the stand-in host answers; the token in
the local sandbox's `workspace/.consola/git-token`, moved into place whole;
the stand-in's `--record` in the record's first batch; then SIGTERM: exit 0
with no end said, no seal and no release, the session left for another runner
(its sandbox on a root, `CONSOLA_TEST_SANDBOX_ROOT`, its host still answering
and its record not stopped), which the test then stops by its id through a
`LocalProvider` on the same root, leaving no process. The cell's stop seals
the record whole (though the local sandbox's stop kills its processes at once,
`CONSOLA_TEST_SANDBOX_STOP=kills`, as E2B's does, since the runner asks the
host to finish first), says `stopped`, lets the lease go, and the runner polls
again with its slot back; with `--record-thread`, nothing of the record is
sent, and the log says why. With `CONSOLA_TEST_SANDBOX_STOP=hangs`
(`LocalProvider`'s `stopHangsForTests`) no sandbox's stop returns: SIGTERM asks
none, and exits 0 at once. A cell that answers every release 503 has a runner
whose session the cell stopped wait for that lease until
`SHUTDOWN_RELEASE_BY`, log the session it leaves to the sweep and exit 0
within the grace. With `CONSOLA_TEST_SANDBOX_CREATE=hangs` no create returns:
SIGTERM leaves it and exits 0 at once. `runRunnerProcess` around a program
whose stop never ends exits 1 past the grace, saying the runner did not stop in
time. A line of about half a megabyte logged just before `process.exit`
arrives whole. In every case every stderr line is the log's JSON, neither
stderr nor any call the runner made holds the pool's token, the model key or
the git token, and stdout is empty; the secret checks of its units read what
was logged through `memoryLog`, the same pipeline. A claim the runner cannot
read (a token past `GIT_TOKEN_MAX`) is claimed once and given up with
`claim_unreadable` and `gitToken.token`, and nothing is started. It runs the
real bin for each start failure, for a SIGTERM while it loads, and on E2B for
the modules it loads ("It loads no agent code"). No test starts a CLI or an
agent: a local sandbox runs the stand-in host, which ends by itself once idle
for its `--idle-minutes`, as the real host does (its `record-done` with
`--record`, then `exit`, then exit 0), so a sandbox whose runner went away
leaves no process running for good.
`testing/localProvider.test.ts` holds the local sandboxes' own rules: a
sandbox's variables over the machine's few, and none of the runner's; `mv -f`
and nothing else off the template; no variable written unless a test asks; ids
the protocol reads; a sandbox one provider made, attached by another on the
same root, which runs commands in it; the host's `--follow-socket` and a
socket path of 100 bytes refused; a released command that runs on, unheard and
never settled, ended by another provider's stop by id; a command another
provider started, ended by the maker's stop, which marks the record stopped
first; the follow script's command line and variables, and its 127 with no
follow host; the finish script from another provider; and the stand-in host
ending by itself once idle.
`sandboxSessions.test.ts` drives the sessions over the fake provider, from
claims, the update sender a stand-in that reads every call as the cell would
(the sandbox's id said first; the git token's file written before the start
script, by a command naming no token, and a fresh one written over it, the
newest last; no token in any update, log line, variable or command line; a
session let go read, renewed and stopped no more, its command let go of and
its copy dropped; every session left as the runner stops, with no end, seal or
stop, its command let go of, within the leave's bound, and a sandbox still
being made stopped once made; a takeover attached by its id, renewed at once,
its claim's token put over the old one before its follow (a fresher one
instead, none with no repository, a failed write logged and the takeover going
on), followed from the cell's point, `running` at the same address on the follow's
`ready` and logged as taken over, its next batch numbered the point's held, its
end the follow's, and none of a sealed record copied; a takeover whose sandbox
is gone, whose follow ends 127 or 1 before `ready`, that the cell stops before
`ready`, or that is past its cap, saying no end, its lease to be let go
(`endsUnsaid`); a follow that does not start, an attach that does not answer in
time; its cap counted from `startedAt`; a takeover whose follow ended, or a
session whose command's handle failed (ready or not, once its sandbox's id was
said), stopping its sandbox only once the cell took its end, and nothing when
another runner holds its lease; a session claimed again forgetting its old
path's end, and keeping a stop asked before its takeover; a seal on its way
kept as the runner leaves; a
session
not `settled` while its sandbox's stop, behind its end said, is still under
way; a stop, an abandon or a token before the start began or while it runs; a
session the work fails (`fail`), ready or before its start began, saying its
failure in those words; a
session's record lines reach its own copy alone, scrubbed, and its end seals it, over a
stand-in of the cell's record calls that reads each as the cell would; a record
line that is refused, not JSON or too long ends what the copy takes, its seal
says `copy-fell-behind`, and a finishing stop waits no more for its
`record-done`; the cell's stop and the lifetime cap ask a ready host to finish
first, so its record seals whole, while a template with no finish script, or a
host that does not finish within the grace, leaves it `unfinished`).
`core/recordCopies.test.ts` holds the copies' rules, against the protocol's own
judge as the cell keeps it: the batches, the scrub and the chunks; one message
at a time, an ack, a resend, the waits after a failure, the sixtieth send, a
refusal, `lost`, a refused call, answers held to what was sent, a session with
no lease, the holds' cap, `done` through each state, a secret added once the
copy began, a line it could not read sealing the copy at once, a left copy
keeping only a seal on its way, and a copy
resumed from a point (its first batch numbered the point's held, a
`record-done` counting the record's totals whole, the cap counted from the
point's bytes). `adapters/recordCopies.test.ts` runs the copier over a
stand-in `CellApi` and lease book: each copy one call at a time, in order, each
with its lease; a copy whose session has no lease, or loses it while being
sent, dropped with no call; a failure sent again after the wait, the same text;
`lost`, a refused call and a let-go session sending nothing more; a broken copy
sealed before its session ends; a resumed copy numbered from the point; an
answer to a call made under a lease lost since moving nothing of the copy the
session was claimed again with.
`work.test.ts` holds the work over a stand-in cell and stand-in sessions: the
claims, keepers, releases and update sender, a claim whose answer could not be
read given up at once and the cell told why (again while it does not answer,
until `lost`, or left to run out; once alone to a cell that does not know the
call; never for a takeover's claim, left to run out), a renewal that could not be read logged
once and renewed on, failing nothing while the git token held has time left or
once a fresh one is read, and failing its session once, its lease still
renewed, when that token is about to run out unheard, and the takeovers (one claimed
and taken over, its key and token held first; one whose renewal is lost let go,
never stopped or released; one that could not run released at once; one left
as the runner stops forgotten with no call; one whose path here is not over
not claimed; a late `lost` for the lease before leaving the one held now; no
renewal of a session being left; a left session's lease forgotten only once its
seal is answered; and, for a session lost and claimed again, its old path's end
forgotten before its keeper looks, an update said under the old lease never sent
under the new one, a late end of the old lease never taken as the new one's, and
a fresh token heard under the old lease never written).
`@consola/cloud-session-e2e` runs the same runner against the built cloud app,
end to end, its sandboxes running the real host, and the stand-in with
`--record` for the case that reads a sealed record back from the app; and two
runners on one root, the second taking over the session of the first, killed
or stopped with SIGTERM, or, on a template with no follow script, unable to
(`packages/cloud-session-e2e/AGENTS.md`, "A session outlives its runner").

## Running it

```bash
pnpm --filter @consola/runner test        # vp test run (Vite+), config in vite.config.ts
pnpm --filter @consola/runner typecheck   # effect-tsgo
node --env-file=apps/runner/.env apps/runner/src/main.ts \
  --api-url http://127.0.0.1:3100   # from the repo root
```

In a container: `Dockerfile` builds the runner's image from the
repository's root (the pruned workspace, production dependencies alone, as the
node user, `node src/main.ts` its entrypoint, so its flags follow the image's
name), and the root's `compose.yaml` runs it behind its `runner` profile,
sharing the API's network so `--api-url http://127.0.0.1:3100` reaches the API
on loopback (`apps/cloud-api/README.md`, "Run the whole cloud with Docker").

The runner loads `@consola/runner-protocol` and `@consola/sandbox` from their
built `dist/`, which a fresh checkout does not have. Build them once first, and
after changing either: `pnpm exec turbo run build --filter=@consola/runner^...`
(the package's own `test` and `typecheck` through Turborepo do it for you, as
`pnpm test` does, and so does `pnpm dev:cloud:all`).

Its settings live in `apps/runner/.env`, made by copying `.env.example`
beside it, which says what every line is for: `CONSOLA_RUNNER_SECRET` (the
API's `RUNNER_SECRET`), `E2B_API_KEY` and `CONSOLA_SESSION_TEMPLATE`. It is never committed, and `pnpm install`
links a worktree's to the main checkout's. `pnpm dev:cloud:all`
(`tools/dev-cloud.mjs`, its runner's part `tools/dev-runner.mjs`) starts the
runner once the API answers, only when that file exists and the API's `.env`
sets `RUNNER_SECRET` and `CONNECTION_SECRETS_KEY` (which the pool opens each
workspace's model key with); otherwise it says which is missing and starts
none. A `RUNNER_WORKSPACE_ID` left in the API's `.env`, which the API refuses
to start with, starts none either, with a line saying to remove it. A
runner's `.env` still at `packages/host/.env`, where it lived while the runner
was the host's, is read there, with a line saying to move it. Once it starts,
it says what a workspace needs before its sessions start: a model key for its
harness in Settings › Model keys, and GitHub connected for a session on a
repository. The whole local cloud session demo, the
template and the gateway included, is `packages/host/AGENTS.md`'s "Local cloud
session demo".

## Licensing

`@consola/runner` is AGPL-3.0-only, Consola's own code. It bundles nothing and
is never published: it runs from source on Consola's servers. Its one
third-party SDK is E2B's, an ordinary dependency of `@consola/sandbox`, loaded
only by production's provider. It carries no agent SDK, closed-source or not
("It loads no agent code"). Fixtures and examples use Acme, Sprocket and the
`sprocket` org, never real names.
