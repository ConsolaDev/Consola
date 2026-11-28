# AGENTS.md

This file guides coding agents working in `packages/runner-protocol`
(`@consola/runner-protocol`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`.
Paths below are relative to `packages/runner-protocol`.

## What it is

What a runner (`@consola/runner`, `packages/runner`), its cell, the cloud app
(`apps/cloud-api`), and the session hosts it starts (`@consola/host`) say to
each other, written once so that no side keeps its own copy:

- the messages over the runner's socket. Runner to cell: `hello`
  (`runnerId`, the `repositories` and `harnesses` it offers, the
  `runningSessionIds` it still holds, and `endedSessions`, the sessions that
  ended while the socket was down, each with its real end) and
  `session.update` (`status`, `hostUrl`, `hostHeaders`, `title`, `error`,
  `agentRun`). Cell
  to runner: `session.start` (with `agentRun` for an agent run, below) and
  `session.stop`. Read with `readRunnerMessage` and `readCellMessage`.
  `session.start`'s `repository` is optional: left out, the session has none
  (below, "Agent runs");
- the session pass both sides check: `PASS_AUDIENCE`, `PASS_TYPE` (the JWS
  `typ`), `PASS_MAX_LIFETIME_SECONDS`, `PassClaims`, `passClaims` (builds the
  claims, throws on a grant the reader would refuse) and `readPassClaims`;
- the lines a session's host prints on its stdout, `HostLine`, read with
  `readHostLine` ("The host's lines", below);
- the start script's own line, `StartScriptLine` (`exit` with `clone-failed`),
  read with `readStartScriptLine`. It is not one of the host's lines;
- a line of a sandbox's stdout, whichever it is: `readSessionLine` reads the
  start script's own, one of the host's, or neither (`SessionLine`), as the
  runner reads every line and the host's tests read the bundle's and the start
  script's; and `REDACTED`, what a secret becomes in text that leaves a
  sandbox for the cell, which the runner writes for every secret it takes out
  and the start script for the git token;
- the template a session's sandbox starts from: `SESSION_TEMPLATE`
  (`consola-session`), or the one `SESSION_TEMPLATE_VARIABLE`
  (`CONSOLA_SESSION_TEMPLATE`) names, read with `readSessionTemplate`. The
  runner starts sessions from it and the host's `template:build` builds it
  (`packages/host/sandbox-template/`), so the two agree on its name;
- a follow-up, what the cell sends an agent run's host for its orchestrator
  (`FollowUp`, `readFollowUp`, `readFollowUpReceipt`; "Follow-ups", below).
  It goes from the cell to the host directly, never over the runner's socket.

It signs nothing and verifies nothing. The cell signs a pass; the host checks
its signature, the time against now (`exp <= now` is expired, and the clock
skew applies to `iat` only) and `sid`.

The cloud app's `company` part, the runner, the host and the session gateway
import it, from any layer (`company`'s `domain` and `application` included);
the app's `accounts` part never does. It is MIT, with its own `LICENSE`,
because people who run their own runners build against it (root `AGENTS.md`,
Licensing). It must not import from `apps/*` or any other workspace package.

## The rule

The package does no I/O, so inner layers can import it:

- a source file imports only other source files in `src/`: no package, no
  `node:` builtin, no test code. `package.json` has no `dependencies`;
- it refers to no global that reaches the machine (`MACHINE_GLOBALS` in
  `src/boundary.test.ts`): the process, the network, `crypto`, `console`, the
  clock and the timers. Globals that do no I/O (`URL`, `Number`, `JSON`) are
  fine;
- `src/index.ts` holds only `export … from`;
- `src/read.ts` holds the readers' helpers, since the package may import no
  workspace package.

`src/boundary.test.ts` enforces it from the syntax tree.

## Reading what the other side sent

Each reader returns `{ ok: true, value }` or `{ ok: false, reason }`, and never
throws on what it reads.

- **Strict.** A missing field, a field the protocol does not name, a `type` it
  does not know, a repository that is not `owner/name` (no `.` or `..` name, no
  name starting with `.`) and a `hostUrl` that is not an origin are refused.
  `hostUrl` is exactly what `exposePort` gives: `https:`, or `http:` for
  `127.0.0.1`, `localhost` and `[::1]` (local sandboxes), with no user info,
  path, query or fragment. `ws:` and `wss:` are refused.
- **A host's headers** (`hostHeaders`, `HostHeaders`, read with
  `readHostHeaders`) are what every request to `hostUrl` must carry to reach
  the host through its sandbox's provider: a locked sandbox's credential
  (E2B's traffic token), as `@consola/sandbox`'s `exposePort` names it. They
  come only with `hostUrl` (refused otherwise), since they belong to that
  address, and an update with an address and none says it needs none. At most
  `HOST_HEADERS_MAX` (4); each name lowercase (`[a-z0-9][a-z0-9-]{0,63}`) and
  none a client or proxy sets for itself (`authorization`, `cookie`, `host`,
  `origin`, the hop-by-hop ones, `sec-*`, `proxy-*`, `x-forwarded-*`…), so a
  caller adding them never replaces its own; each value visible ASCII, spaces
  only inside, at most 1024 characters. A value is a credential: whoever
  calls the host (the cell's follow-ups, the session gateway) adds them, and
  none reaches a browser or a log. A refusal names neither a header nor its
  value.
- **Reasons name the field, never its contents**, so a reason can be logged.
  Branch on `ok`, never on a reason's wording.
- **Sessions that ended while the socket was down** ride in `hello`'s
  `endedSessions`. The cell applies them before it judges `runningSessionIds`,
  so a session that ended keeps its real end instead of becoming "the runner
  restarted".

## The host's lines

A session's host (`consola-host session`) tells its runner what it is doing
by printing lines on its stdout (`src/hostLine.ts`). Each line is one JSON
object, a `HostLine`, and the host prints nothing else there:

- `ready` with the `port` it serves the session at (1 to 65535). The session
  is idle, and its thread has its first title.
- `dev-pass` with a `pass` and its `expiresInSeconds`, with `--dev` only, right
  after `ready`.
- `title` with the thread's `title` (it may be empty) and `status` with the
  session's `status`, each as it changes. A status is one of
  `HOST_SESSION_STATUSES` (`working`, `waiting`, `idle`). It is not
  `SessionStatus`, which the runner tells the cell.
- `exit` with the `reason` `idle`: the host is stopping by itself.
- `agent-run` with an agent run's report (`AgentRunReport`, "Agent runs"
  below) as it changes, its fields beside `type`.

`readHostLine` reads one line, parsed from JSON, as strictly as the other
readers. `HOST_LINE_TYPES` names every `type`. The start script's
`clone-failed` line is none of them.

**The lines are untrusted.** The host shares its sandbox with the agent, and
the agent can write the host's stdout. So a line is what the sandbox printed,
never proof that the host printed it. The runner ties each stream to its own
sandbox, so a line speaks only for that sandbox's session, and it trusts
nothing a line says. The cell hears only what the runner checked: the
`hostUrl` and `hostHeaders` the provider gave for a port, never a line's text,
and a title or a report scrubbed and bounded. `packages/runner/AGENTS.md` ("What a
line becomes") says what each line moves.

## Agent runs

A session can start as an agent run (`src/agentRun.ts`): an automation's
orchestrator agent takes the first turn and dispatches the others, with no
one typing its first message or approving its commands.

- `session.start` may carry `agentRun` (`AgentRun`): the orchestrator's
  `agent` name, the whole first `prompt`, an optional `model`, an optional
  `checkout` (a `refs/pull/<n>/head` or `refs/heads/…` ref and the 40-hex
  commit it must be), the `agents` it may dispatch (16 at most, each with its
  whole `instructions`) and the factory `files` (128 at most, relative paths),
  which the runner writes under `AGENT_RUN_FACTORY_DIR`. The repository is
  cloned in `SESSION_REPOSITORY_DIR`.
- **No repository.** A factory may name none, so a start may leave
  `repository` out (absent, never `null`, which is refused). The session then
  works in `SESSION_REPOSITORY_DIR` left empty, and the runner gives its
  sandbox no git credentials. A start with no repository may name no
  `checkout`, since there is nothing to fetch it from (refused, naming both).
  A runner's `hello` still offers its repositories: a start that names one
  names one the runner offers.
- `session.update` may carry `agentRun` (`AgentRunReport`): the run's `state`,
  the orchestrator's last message as `summary`, and the `agents` it dispatched.
- Read with `readAgentRun` and `readAgentRunReport`; a bad one refuses the
  whole message, naming `agentRun`. Caps: `AGENT_RUN_PROMPT_MAX`,
  `AGENT_RUN_FILES_MAX_BYTES` (characters) and `AGENT_RUN_SUMMARY_MAX`.
- `prompt` and each agent's `instructions` are composed by the cell; the
  runner passes them on as they are and never interprets them.
- Both sides cap the socket's frames at `RUNNER_SOCKET_FRAME_LIMIT_BYTES`
  (4 MiB), so an agent run fits in one `session.start`.

## Follow-ups

A person's message for a running agent run's orchestrator (`src/followUp.ts`),
such as a reply in the Slack thread that started it. The cell sends it to the
session's host straight away, at the `hostUrl` the runner reported:
`POST <hostUrl>` + `FOLLOW_UP_PATH` with `Authorization: Bearer <pass>`, a
pass for the person who wrote it (`sub`), and a JSON body of at most
`FOLLOW_UP_BODY_MAX_BYTES`.

- **The body** (`FollowUp`, read with `readFollowUp`) is exactly `key` (the
  sender's idempotency key, `[A-Za-z0-9._:-]`, 128 at most), `text` (what the
  person wrote, whole, not blank, `FOLLOW_UP_TEXT_MAX` characters at most) and
  `authorLabel` (who wrote it in the sender's words, such as `a teammate in
  Slack`: one line, no control character, `FOLLOW_UP_AUTHOR_LABEL_MAX` at
  most). No name or email: the person is the pass's `sub`.
- **The answer.** `200` with a `FollowUpReceipt` (`readFollowUpReceipt`):
  `delivered`, or `already-delivered` when the same follow-up (its key, text
  and author) was delivered before. Other words or another author under a
  used key are a follow-up of their own, never swallowed. The host decides and
  words everything else: the fence, who wrote it, and where it goes
  (`packages/host/AGENTS.md`, "Agent runs").
- The text is untrusted. The host fences it, and nothing puts it in a command
  line or an environment variable.

## Changing the protocol

The cell and the runner deploy apart and every reader refuses what it does not
know, so the side that reads goes first: add a field or a message to the
reader and its handling, then to the sender. Removing one goes the other way.
A host and its runner deploy apart too (the host from the session template),
so the same order holds for the host's lines.

## Building and using it

Consumers import its build (`dist/`). `pnpm --filter @consola/runner-protocol
build` after changing it; Turborepo builds it before a dependent's tasks.

## Tests

A test sits beside its module. Each reader is tested on the value after
`JSON.stringify` and `JSON.parse`, with a case for every refusal.
