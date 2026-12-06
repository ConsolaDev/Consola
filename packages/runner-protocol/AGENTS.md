# AGENTS.md

This file guides coding agents working in `packages/runner-protocol`
(`@consola/runner-protocol`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`.
Paths below are relative to `packages/runner-protocol`.

## What it is

What a runner (`@consola/runner`, `packages/runner`), its cell, the cloud app
(`apps/cloud-api`), and the session hosts it starts (`@consola/host`) say to
each other, written once so that no side keeps its own copy:

- the messages over the runner's socket, which no runner of this repository
  dials since PR G ("the runner over HTTPS": `@consola/runner` makes the
  pool's calls alone, below); the socket and these messages go in PR I.
  Runner to cell: `hello`
  (`runnerId`, the `repositories` and `harnesses` it offers, the
  `runningSessionIds` it still holds, `endedSessions`, the sessions that
  ended while the socket was down, each with its real end, and, optional,
  `copyingSessionIds`, the records it is still copying out),
  `session.update` (`status`, `hostUrl`, `hostHeaders`, `title`, `error`,
  `agentRun`, `link`), and a record's `record.batch` and `record.seal`. Cell
  to runner: `session.start` (with `agentRun` for an agent run, below),
  `session.stop`, and a record's `record.ack`, `record.resend` and
  `record.refused`. Read with
  `readRunnerMessage` and `readCellMessage`.
  `session.start`'s `repository` is optional: left out, the session has none
  (below, "Agent runs");
- the session pass both sides check: `PASS_AUDIENCE`, `PASS_TYPE` (the JWS
  `typ`), `PASS_MAX_LIFETIME_SECONDS`, `PassClaims`, `passClaims` (builds the
  claims, throws on a grant the reader would refuse) and `readPassClaims`;
- an MCP app document's grant (`src/appDocumentGrant.ts`, 42.45, CON-213),
  which the cloud app signs and the session gateway checks before it serves an
  ended session's saved document on its app origin: `APP_DOCUMENT_GRANT_TYPE`
  and `APP_DOCUMENT_GRANT_AUDIENCE`, a pass's neither, so no pass is ever read
  as a grant nor a grant as a pass; `APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS`
  (60); `AppDocumentGrantClaims` (`aud`, `sub` the person, `sid` the session,
  `att` the attachment id, `iat`, `exp`), built by `appDocumentGrantClaims` and
  read by `readAppDocumentGrantClaims`; and the address it rides in, since a
  frame loads by address alone: `appDocumentUrl` (the origin, the attachment
  id as the path's one segment, the grant in `APP_DOCUMENT_GRANT_PARAM`) and
  `appDocumentOfPath`, which reads the id back;
- a sandbox link's contract ("Sandbox links", below, 42.49, CON-217): the
  ports a link may name and how many, the runner's report of one, its grant
  and its address;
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
  It goes from the cell to the host directly, never over the runner's socket;
- the frame of an ended session's record (`src/conversationRecord.ts`): what
  the host, the runner and the cloud app write and read of a record without
  opening its items ("An ended session's record", below);
- how that record is copied out of the sandbox (`src/conversationRecordCopy.ts`,
  with its lines in `src/hostLine.ts` and its messages in `src/messages.ts`):
  the host's record lines, the runner's numbered batches and seal, the cell's
  answers, their caps, the bounds on a copy that never moves, and the rule the
  cell judges each numbered message by ("Copying a record out", below).
- what a pool's runner and the cloud app say over HTTPS (`src/pool.ts`; "The
  pool's calls", below): the runner's long poll for work, its lease, update,
  batch and seal calls, and the cloud app's answers, among them the claim of a
  session's start and the lease's renewal, with the runner's follow request to
  a session's host and where a record's copy stands (`RecordCopyPoint`). Each reader is strict, and a call
  about a session speaks only of the session its path names.
- what desktop main and the machine host say about a folder's own settings
  before a session opens in it (`src/folderQuestion.ts`: `FolderAnswer`,
  `FolderQuestion`, `MachineRefusal`; "A folder's own settings", below). On
  the Mac, desktop main plays the runner's part for the machine host.

Desktop main compiles as CommonJS with `node10` resolution, which reads a
package's top-level `main` and `types`, never `exports` or a subpath: so
`package.json` names the root entry both ways, and main imports everything
from the root (`@consola/runner-protocol`), which re-exports every module. At
run time Electron's Node loads this ESM package with `require` (seen with
Electron 43's Node 24.22.1). Desktop main depends on it (CON-205), so a
change here runs the desktop's jobs in CI, since Turborepo counts it.

It signs nothing and verifies nothing. The cell signs a pass; the host checks
its signature, the time against now (`exp <= now` is expired, and the clock
skew applies to `iat` only) and `sid`. A grant is signed and checked the same
way, by the cell and the session gateway, which also checks `att` against the
path.

The cloud app's `company` part, the runner, the host and the session gateway
import it, from any layer (`company`'s `domain` and `application` included);
the app's `accounts` part never does. So does `@consola/conversation`, for the
record's frame its envelope builds on: this package keeps that package's rule
too (no dependency, no I/O, loads anywhere, a browser included), so a change
here reaches it and everything that imports it. It is MIT, with its own
`LICENSE`, because people who run their own runners build against it (root
`AGENTS.md`, Licensing). It must not import from `apps/*` or any other
workspace package.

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
- **The one exception is a record's frame**, which is kept long after it is
  written and read by readers of every age: its reader leaves out a field it
  does not name (and does not give it back, so nothing rides along) instead of
  refusing the record ("An ended session's record", below). So does every
  reader of what a line or a message carries of a record (a head, a
  document, a batch's part, a seal's end), while the line's or the message's
  own fields stay strict: a newer host's head field is never refused at the
  first hop ("Copying a record out").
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
- `sandbox-link` with a `port`: the agent asked for a link to a server on that
  port in the sandbox ("Sandbox links", below). It names no one.
- The session's record, in order: `record-head` with its `head`,
  `record-event` with each `event`, `record-app-document` with each
  `document`, `record-app-document-chunk` with each `chunk` of a document's
  bytes, and `record-done` with what the host says of its `copy` and how many
  event and document lines the record holds ("Copying a record out", below).
  After a print from a point (a runner that took the session over,
  `RecordCopyPoint`), those are the point's counts plus the lines the runner
  received, which is what it checks them against.

`readHostLine` reads one line, parsed from JSON, as strictly as the other
readers, but what a record line carries of the record, which it reads as the
record's reader does. `HOST_LINE_TYPES` names every `type`. The start script's
`clone-failed` line is none of them.

**The lines are untrusted.** The host shares its sandbox with the agent, and
the agent can write the host's stdout. So a line is what the sandbox printed,
never proof that the host printed it. The runner ties each stream to its own
sandbox, so a line speaks only for that sandbox's session, and it trusts
nothing a line says. The cell hears only what the runner checked: the
`hostUrl` and `hostHeaders` the provider gave for a port, never a line's text,
and a title or a report scrubbed and bounded. `packages/runner/AGENTS.md` ("What a
line becomes") says what each line moves.

## Sandbox links

A sandbox link (42.49, CON-217, `src/sandboxLink.ts`) is a way into a server
something in a cloud session's sandbox runs on a port of its own (a dev server,
a preview). The agent asks for one with Consola's `consola_sandbox_link` tool;
the conversation shows it as a card. The sandbox stays locked: a browser
reaches the port only through the session gateway, on an origin of the link's
own, with the sandbox's credential added there.

- **Which ports.** `isLinkPort`: a whole number from 1 to 65535. A session has
  at most `SANDBOX_LINKS_PER_SESSION_MAX` (8), counted by the host, the runner
  and the cell alike, and never the host's own port, nor one of
  `SANDBOX_PROVIDER_PORTS` (E2B's in-sandbox daemon, envd, on 49983), which a
  sandbox provider's own services hold: a link to one would hand whoever opens
  it the whole sandbox. The list is here because the host, which runs in the
  sandbox and knows no provider, refuses them to the agent in words; the
  runner refuses them too, beside its provider's own
  (`@consola/sandbox`'s `Sandboxes.reservedPorts`), and its tests hold the
  E2B provider's within this list.
- **The host's ask** is the `sandbox-link` line (`{ type, port }`), which may
  be the agent's like any line, so it moves nothing but that sandbox's ports.
- **The runner's report** is `session.update`'s `link` (`SandboxLinkReport`,
  read with `readSandboxLinkReport`, strictly): `port`, the provider's `url`
  for it (an origin, as `isHostUrl` reads `hostUrl`), its `headers` (a locked
  sandbox's credential, read as `hostHeaders` are, never logged or quoted) and
  `endsBy`, when the sandbox ends at the latest (whole seconds since the
  epoch: the session's start and the runner's lifetime cap), so no link is
  ever said to outlive its sandbox. It names no one: who may open a link is
  the cell's to say.
- **The grant** carries a person's first visit to a link, since a browser's
  navigation carries no header: `SandboxLinkGrantClaims` (`aud`, `sub` the
  person, `sid` the session, `port`, `iat`, `exp`), built by
  `sandboxLinkGrantClaims` and read by `readSandboxLinkGrantClaims`, for
  `SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS` (60) at most, under
  `SANDBOX_LINK_GRANT_TYPE` and `SANDBOX_LINK_GRANT_AUDIENCE`, neither a
  pass's nor an app document grant's, so none is ever read as another.
- **The address.** A link's host is `<session id>-<port>` under the gateway's
  links host name (`SANDBOX_LINK_PLACEHOLDER`, `{link}`):
  `sandboxLinkLabel` writes the label (none for a session id that cannot
  stand in a host label) and `sandboxLinkOfLabel` reads it back, split at its
  last dash, a port with no leading zero, so one link has one label.
  `sandboxLinkGrantUrl` is a first visit's address: the link's root, the grant
  in `SANDBOX_LINK_GRANT_PARAM` (`consola_link_grant`), which the gateway takes
  out before anything reaches the sandbox.

## Agent runs

A session can start as an agent run (`src/agentRun.ts`): an automation's
orchestrator agent takes the first turn and dispatches the others, with no
one typing its first message or approving its commands.

- `session.start` may carry `agentRun` (`AgentRun`): the orchestrator's
  `agent` name, the whole first `prompt`, an optional `model`, an optional
  `checkout` (a `refs/pull/<n>/head` or `refs/heads/…` ref and the 40-hex
  commit it must be), the `agents` it may dispatch (16 at most, each with its
  whole `instructions`) and the `files` (`AGENT_RUN_FILES_MAX`, 512, at most,
  each a relative path of `AGENT_RUN_FILE_PATH_MAX`, 300, characters at most),
  which the runner writes under `AGENT_RUN_FACTORY_DIR`: the factory's own
  (`agents/`, `skills/`) and the skills of the plugins installed for its
  workspace, each plugin under `plugins/<plugin>/` (CON-268,
  `apps/cloud-api/AGENTS.md`, "Agent runs"). The repository is cloned in
  `SESSION_REPOSITORY_DIR`.
- **No repository.** A factory may name none, so a start may leave
  `repository` out (absent, never `null`, which is refused). The session then
  works in `SESSION_REPOSITORY_DIR` left empty, and the runner gives its
  sandbox no git credentials. A start with no repository may name no
  `checkout`, since there is nothing to fetch it from (refused, naming both).
  A runner's `hello` still offers its repositories: a start that names one
  names one the runner offers.
- **Its MCP servers** (`AgentRun.relay`, optional: only when an agent of the
  run names a server). `{ url, agents: [{ agent, token, servers }] }`: the
  relay's origin (`https:`, or `http:` on loopback, read as a `hostUrl` is),
  and, for each agent that names a server, its own token and its servers by the
  names its file gives them. An agent reaches one at `<url>/mcp/<name>` with
  `Authorization: Bearer <token>`.
  - **One token per agent.** A token reaches its own agent's servers and tools
    and no other's, so two agents that name one server differently each see
    their own list. The reader refuses one token given to two agents.
  - A token is exactly 64 base64url letters, as the cell makes one. It is a
    secret: no reason of `readAgentRun` holds one, or the name of a field
    `relay` should not have, and whoever holds an `AgentRun` logs none of them.
  - `agents` is at least one, each once, at most `AGENT_RUN_RELAY_AGENTS_MAX`
    (17: the run's first agent and the 16 it may dispatch), each the run's first
    `agent` or one of `agents`.
  - `servers` is at least one, each once, at most `AGENT_RUN_RELAY_SERVERS_MAX`
    (20, as many as an agent's file may name). A server's name is the files'
    (`[a-z][a-z0-9-]{0,63}`), never one of Consola's own (`isOwnServerName`,
    below).
  - **Consola's own server names** (`src/ownServers.ts`) are one list, which
    every side reads: `consola`, `t3-code` (`CONSOLA_MCP_SERVER`, the name
    every harness gives Consola's own server in its CLI, t3's), `t3code` (the
    tool rows read it as Consola's too), and any name starting `consola-` or
    `t3-code-` (Codex's `t3-code-direct`, `CONSOLA_MCP_DIRECT_SERVER`, and any
    later): `OWN_SERVER_NAMES`, `OWN_SERVER_PREFIXES`, `isOwnServerName`. The
    cloud app refuses a connection of such a name, this reader a run's server,
    the host a relay server; and the harness adapters register Consola's
    server under these constants, through `@consola/conversation`'s
    re-export, so the two cannot drift. A server of such a name would take
    the place of Consola's own in an agent's CLI, or have its tools shown as
    Consola's.
  - **Deploying it.** The reader goes first, as ever: the session template (the
    host reads the file), then the runner, then the cell. An older runner or
    host refuses a run that has `relay`, so the run fails with a reason; it
    never starts with fewer servers. A cell sends none until a factory names a
    server and the deployment has a relay, so it may go out first with no relay
    configured.
- `session.update` may carry `agentRun` (`AgentRunReport`): the run's `state`,
  the orchestrator's last message as `summary`, and the `agents` it dispatched.
  A failed run's `summary` opens with `AGENT_RUN_FAILED_PREFIX` and why, on one
  line, when the host knows; the cell shows that as the run's error.
- Read with `readAgentRun` and `readAgentRunReport`; a bad one refuses the
  whole message, naming `agentRun`. Caps: `AGENT_RUN_PROMPT_MAX`,
  `AGENT_RUN_FILES_MAX`, `AGENT_RUN_FILE_PATH_MAX`,
  `AGENT_RUN_FILES_MAX_BYTES` (characters), `AGENT_RUN_MAX_BYTES` and
  `AGENT_RUN_SUMMARY_MAX`.
- `prompt` and each agent's `instructions` are composed by the cell; the
  runner passes them on as they are and never interprets them.
- **One frame.** Both sides cap the socket's frames at
  `RUNNER_SOCKET_FRAME_LIMIT_BYTES` (4 MiB), and a frame past it closes the
  runner's socket (1009), every session's with it. The caps on a run's texts
  alone do not keep it under: they count characters, a character weighs up to
  six bytes in JSON (`\u0001`), and every dispatched agent's `instructions`
  is a prompt of its own. So `readAgentRun` also refuses a run that weighs
  more than `AGENT_RUN_MAX_BYTES` as JSON, in bytes of UTF-8: the frame less
  64 KiB for the rest of its `session.start`. The cell reads its own start
  back with it before it sends one, so it never sends a start past the frame.
  `src/agentRun.test.ts` ("an agent run in one frame") counts the real JSON
  bytes: the most files at their caps, in characters of three bytes, fit; a
  run of exactly the weight fits, with a start as long as a real one gets; the
  caps at their heaviest are refused.
- **Readers deploy first.** `AGENT_RUN_FILES_MAX` went from 128 to 512 for the
  plugins' skills (CON-268): runners take 512 before any cell sends more than
  128, so deploy the runner first. The weight rule refuses only runs that did
  not fit a frame anyway (give or take the 64 KiB the rest of a start
  takes), and the cell keeps it from the same change.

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

## An ended session's record

A cloud session's conversation lives in its sandbox's memory, and the
sandbox stops after ten idle minutes. Its record is what is kept: one JSON
object, `CONVERSATION_RECORD_VERSION` (1) of `CONVERSATION_RECORD_FORMAT`.
Its `events` are the conversation's items, which only a package that reads
items opens (`@consola/conversation/conversationRecord`, which builds on this
file, `packages/conversation/AGENTS.md`). Every other field is the frame,
defined here, so the runner, the cloud app and the session gateway read,
write and assemble a record with this package alone, and none of them ever
opens an item. The frame holds ids, times, hashes, a policy's domains and a
reason: no item and no text of the conversation.

| Field | What it holds | Who writes it |
| -- | -- | -- |
| `format`, `version` | this JSON is a record, of this version | the host, in the head (`conversationRecordHead`) |
| `threadId` | which conversation: the thread's id, on a host the session's | the host, in the head |
| `startedAt` | when the session started (a UTC time in ISO form) | the host, in the head |
| `events` | the session's own thread's stored events, in order, each a JSON value the frame never opens | the host, each as the session stores it |
| `appDocuments` | the MCP app documents the record names (below) | the host, each as the session saves it |
| `endedAt` | when the session ended (a UTC time in ISO form) | the sealer, in the end (`conversationRecordEnd`) |
| `cutOff` | null for a whole record, or why it is not | the sealer, in the end |

- **The sealer writes the end, never the host**: the runner when the session
  ends, for whatever reason, or the cloud app for a record no runner sealed.
  So a host that crashed, and writes nothing more, still leaves a record with
  an end. `cutOff` is one of `CONVERSATION_RECORD_CUT_OFF_REASONS`:
  `copy-fell-behind` (the host said it left events out rather than hold up a
  turn), `too-large` (the record reached its size cap) and `unfinished` (the
  session ended before its host said the record was done: a crash, the
  sandbox's lifetime). A record names its session's own thread: a batch's
  reader refuses a head whose `threadId` is not the batch's `sessionId`
  ("Copying a record out").
- **`sealConversationRecord`** puts the head, the events, the documents and
  the end together, in the order they become known, with each part read as
  its reader would read it, and returns a result, like every reader here: a
  head or an end the reader would refuse refuses the seal, and a document the
  reader would leave out (an entry it refuses, or an id that repeats an
  earlier one's, which no reader of one entry can see) is left out of the
  record and named in `droppedAppDocuments`. The documents are the host's, so
  the agent's to print, and the seal never throws on them. The events go in
  as they are. `conversationRecordHead` and `conversationRecordEnd` build a
  part from a side's own values, and throw on one the reader would refuse.
- **An MCP app document's entry** (`ConversationRecordAppDocument`):
  `attachmentId` (the id the tool item's MCP app reference names), `sha256`
  (lowercase hex) and `bytes` of the document as the session saved it, and
  the `csp` the tool declared, which whoever serves the document sends with
  it. The cell keeps the id as text, so the reader refuses one that no store
  keeps exactly (`isStorableText`): one holding U+0000, which a Postgres text
  column refuses, or a lone surrogate, which it keeps as U+FFFD, so two ids
  would become one; and one past `CONVERSATION_RECORD_ID_MAX` characters.
  Such an entry is left out and named, never a seal that fails on every
  resend. The hash and the policy's domains are ASCII by their patterns. The document's bytes are not in the record: they travel beside its
  entries, as chunks of its text named by its hash
  (`ConversationRecordAppDocumentChunk`: `sha256`, `index` from 0, `text`, at
  most `CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES`, 512 KiB of UTF-8, and
  `CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX` of them), and the cell keeps
  them beside the record, so a document never has to fit in a part of the
  record, and whoever serves it checks it against the hash (42.46, CON-214).
  A document is HTML saved as text, so its chunks joined are its text, whose
  UTF-8 is its bytes: no chunk needs an encoding of its own. `CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES` is t3's cap on the
  tool's document (5 MiB) plus 72 KiB for the policy t3 writes into what it
  saves (`injectMcpAppCsp`, about 66 KB at most). A policy is read as t3 reads
  one (`APP_DOCUMENT_POLICY_KEYS`, at most `APP_DOCUMENT_POLICY_DOMAINS_MAX`
  domains of `APP_DOCUMENT_POLICY_DOMAIN_MAX` characters, each a
  scheme-qualified origin); `@consola/conversation`'s tests hold the two to
  t3's own checks.
- **Reading it.** `readConversationRecordFrame` reads the whole frame and gives
  `events` back unopened; `readConversationRecordHead`,
  `readConversationRecordEnd`, `readConversationRecordAppDocument` and
  `readConversationRecordAppDocumentChunk` read one part, wherever a protocol
  carries it. An unknown `format` or `version`, a
  missing or malformed head or end field, and an `events` or `appDocuments`
  that is not a list refuse the record. A document whose entry is refused, or
  that repeats another's id, is left out and named in `droppedAppDocuments`,
  and the rest of the record reads: its tool shows as a plain row.
- **The version rule.** A field added as optional, which a reader that does
  not know it leaves out without misreading the rest, keeps the version, and
  every reader leaves out a field it does not name (a record's, a document's,
  a policy list t3 does not name). A change a reader of this version could
  misread (a field's meaning, a required field, a new `cutOff` reason) is a
  new version or waits until every reader knows it, and a reader keeps
  reading every version it ever read, since a record is kept long after its
  host is gone. Readers deploy first, as below.
- **Size.** A record is at most `CONVERSATION_RECORD_MAX_BYTES`, counted as
  it is copied out ("Copying a record out", below).

## Copying a record out

The record lives in the sandbox's memory, so it is copied out while the
session runs, in two hops, and none of them opens an event:

1. **The host to its runner**, as lines on stdout (`HostLine`). In this order:
   `record-head` once (`{ head }`, made with `conversationRecordHead`); then
   `record-event` (`{ event }`) for each event the session's own thread
   stores, what is stored when it starts printing and each new one after, in
   order, with none left out; `record-app-document` (`{ document }`) for each
   MCP app document the session saves, after the first event that names it,
   followed by a `record-app-document-chunk` (`{ chunk }`) for each piece of
   its bytes, unless an entry before it printed the same bytes or they would
   not fit (the host gives documents half the record's cap, and a document
   never stops the copy: one whose bytes do not fit has its entry printed
   alone, which the cell leaves out and names); and `record-done` once
   (`HostRecordDone`: `{ copy, events, appDocuments }`). `copy` is one of
   `HOST_RECORD_COPY_OUTCOMES`: `whole`, `fell-behind` (it could not keep up,
   and stopped rather than hold up a turn) or `too-large` (the next event
   would not fit in a line, or the record would pass its cap). `events` and
   `appDocuments` count the record's `record-event` and `record-app-document`
   lines, so a line the runner did not take (one too long to read, one the
   reader refused) or one the agent added is noticed. They are the record's
   totals: a host that prints from a point (`RecordCopyPoint`, for a runner
   that took the session over) counts the lines before it too, so its counts
   are the point's plus the lines that runner received. Chunks are not counted:
   a document's bytes are checked against its hash instead. After `record-done`
   nothing of the record is printed. So a record's events are always the first
   of its thread's: once a host leaves one out, it prints no more. A record
   line is at most `CONVERSATION_RECORD_LINE_MAX_BYTES` (the frame limit less
   64 KiB), counted in bytes of UTF-8 as the pipe carries them, never in UTF-16
   code units: a runner reads every line up to that many bytes. An honest
   host's event that fits in a line fits in a batch of its own. The host writes
   no end.
2. **The runner to the cell**, as numbered messages: a pool runner sends them
   over the pool's calls ("The pool's calls"), each in a batch call
   (`POST /api/runner/sessions/{sessionId}/record/batches`) or a seal call
   (`…/record/seal`) under the session's lease, one at a time per session,
   each answered before the next goes; the socket's runner sends them as
   frames, until the socket goes (PR I). Each
   `record.batch` (`{ sessionId, sequence, part }`) carries what the record
   gained since the last (`ConversationRecordPart`: the `head` in the first
   batch alone, then `events` and `appDocuments`, each a list, and
   `appDocumentChunks`, the documents' chunks, a list that a part before 42.46
   left out and that a part's reader keeps only when it is there), and a
   `record.seal` (`{ sessionId, sequence, end }`) ends it. They are numbered
   from 0 per session, the seal last, so its `sequence` is the number of
   batches before it. The runner measures every batch it builds
   (`conversationRecordBatchBytes`), one event alone included, and never sends
   one over `CONVERSATION_RECORD_BATCH_MAX_BYTES`: writing a line's JSON again
   can make it longer than the line was (a number printed `1e20` comes back 21
   bytes long, a byte that is no UTF-8 comes back as U+FFFD, three), and the
   agent can print any line. An event that cannot fit in a batch ends the copy,
   sealed `too-large`. A batch over the limit is refused: over the pool's
   calls a 400 or a 413, after which the copy is dropped; on the socket the
   cell would close it (1009), and its resend after the next `hello` close it
   again, so one sandbox would take the workspace's runner socket down. It
   also reads every
   batch it builds back as the cell will (`readRunnerMessage` of its JSON)
   before it sends it, and ends the copy (drops it and logs it with the
   session's id) when its own reader refuses one: the agent can print a
   `record-head` that names another session's thread, which the cell would
   refuse (a 400 over the pool's calls; on the socket, batch 0 dropped
   unanswered and every later message answered with a resend from 0, pushing
   up to 32 MiB through the cell's one runner queue, again and again, until the
   runner gave the copy up). A record line the runner cannot read (longer than
   `CONVERSATION_RECORD_LINE_MAX_BYTES`, not JSON, or refused by its reader)
   is never skipped: the copy takes nothing after it, `record-done` included,
   and its seal says `copy-fell-behind`. The runner writes the
   end when the session ends, its `cutOff` from the host's `record-done` and
   the lines it took, with the point's counts added after a takeover
   (`cutOffForHostCopy`: no `record-done` is `unfinished`;
   counts other than the lines it took are `copy-fell-behind`; otherwise
   `whole` is null, `fell-behind` `copy-fell-behind` and `too-large`
   `too-large`), `too-large` when it cut the copy itself (an event that could
   not fit in a batch, the record's cap), or `copy-fell-behind` when a record
   line could not be read.

Like every line, a record line may be the agent's (above, "The lines are
untrusted"): the runner reads each stream for its own sandbox's session, so a
line can only ever add to that session's record, and a record the agent
spoils is its own session's alone.

**The cell's answers**, each the answer of `judgeConversationRecordMessage`
(below):

- `record.ack` (`{ sessionId, sequence }`): the cell holds every message of
  that record up to and including `sequence`. It is cumulative, and sent only
  once the message is kept where the cell keeps records, the message and the
  copy's state in one transaction, never once it is read: a runner counts a
  message kept on an ack alone, never on a pong or on the socket staying open,
  so nothing the cell dropped (on a socket whose `hello` was being judged, or
  that another replaced: CON-108's gap) is ever counted as kept. A repeat, and
  any message below a sealed record's last, is answered with the ack of the
  last message the cell holds.
- `record.resend` (`{ sessionId, sequence }`): a message came past the next
  one the cell takes, so one before it never reached the copy (a store that
  failed, say): the cell holds every message below `sequence` and none from it
  on, and the runner sends every message from `sequence` again, in order. A gap
  is not a refusal: nothing was lost on the runner's side, and the copy goes
  on. A pool runner sends one message at a time, so a resend answers the one
  it sent: it lets go every message below the number (the cell holds them) and
  sends from it. On the socket one comes for each message the cell read past
  the gap, so the socket's runner resends once per gap: it ignores a
  `record.resend` from the number it last resent from until an ack moves past
  it (should that resend fail again, the overdue probe below covers it: it
  sends the message that resend asked for once more, which the cell keeps, and
  later probes go on from there).
- `record.refused` (`{ sessionId, sequence, reason }`, the judge's reason, at
  most `RECORD_REFUSAL_REASON_MAX` characters): the cell can never keep this
  record's copy. It keeps nothing more of it and seals what it holds at once,
  `too-large` for the cap and `unfinished` otherwise; the runner drops what it
  holds of it and sends no more.

**A record the cell cannot keep.** What the judge refuses, and what the cell's
store refuses for good, the cell refuses, and seals the record at once (with
no batch held there is no record to seal). A store that fails for now keeps
nothing and answers nothing it can act on (a 503 over the pool's calls), and
the runner sends again. A copy that never moves is bounded on the runner's
side, each bound giving the copy up: the runner drops what it holds of it and
logs it with the session's id; a pool runner then lets the session's lease go
once its end is taken, and the cell seals what it holds `unfinished` at the
release, while the socket's runner lists the session in `copyingSessionIds`
no more, so the cell seals it `unfinished` at the next `hello`. The bounds:

- on the socket alone, its oldest unacknowledged message has gone
  unacknowledged for `CONVERSATION_RECORD_GIVE_UP_MS` (an hour) of time
  connected to the cell (a pool runner does not read it, and PR I removes it);
- or that message has been sent `CONVERSATION_RECORD_RESENDS_MAX` (60) times,
  the first send included, with no answer that moves the copy: a pool runner
  waits 1 s after a failed send, doubling to a minute, so it gives up after
  about an hour of a cell that does not answer, longer when calls time out; on
  the socket, one that
  drops and comes back keeps the connected time short, while every `hello`
  sends the copy again;
- or, across all its copies, the runner holds more than
  `CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES` (256 MiB: its unacknowledged
  messages, each as `conversationRecordBatchBytes` counts a batch, and what it
  has read and not yet batched). While the cell is away no copy moves and
  neither bound above runs out; past this one the runner drops its oldest
  copies (the oldest unacknowledged message first) until it holds no more.

A message the cell's reader refuses names no session it can trust, and is
dropped unanswered; the runner reads its own batches first (above), and these
bounds end what is left.

**Resending.** A runner holds every message the cell has not acknowledged. A
pool runner sends the same message again when its call gets no answer it can
act on, after its wait, and from the number a `record.resend` names. The
socket's runner sends them again, in order, after each `hello` and when a
`record.resend` asks (above). When an ack is overdue on the socket (the
database may be down), it probes: it sends one message of the copy again,
alone, and the cell's answer (an ack of what it
holds, or a resend from the first it lacks) says what to send next, so a cell
that is only slow, still holding the rest in its queue, is never sent them
twice (`packages/runner/AGENTS.md`, "Copying a session's record out"). An
answer never says that an earlier message was lost: the cell answers in the
order it read, but a message sent again may still wait in its queue as it was
first sent. The cell drops a repeat (the same content under a number it holds)
and acknowledges it, so a resend costs nothing.

**Who will seal a record.** Over the pool's calls the lease says it: the runner
holding a session's lease seals its record, and holds the lease until the
cell acknowledges the seal or the runner drops its copy; when a lease goes
with the record unsealed (released, or removed by the sweep once its session
ended), the cell seals what it holds `unfinished` (`apps/cloud-api/AGENTS.md`,
"The runner pool"). On the socket, until it goes in PR I, it is `hello`'s
`copyingSessionIds`. A runner lists a session in `copyingSessionIds` from, at
the latest, the moment it leaves `runningSessionIds`, until the cell
acknowledges its seal or the runner drops its copy (refused, or given up). As
it judges a `hello`, and only then, the
cell seals a record it holds unsealed whose session that `hello` lists in
neither `runningSessionIds` nor `copyingSessionIds`: no runner will seal it
(its runner restarted and lost it, or gave it up), so the cell seals it itself,
`unfinished` (`conversationRecordEnd`), with what it holds. Never at another
moment: a session started after that `hello` is in neither list, and a cell
that sealed a record at its session's end would seal it mid-copy and refuse
the runner's own seal.

**Reading them.** `readRunnerMessage` and `readCellMessage` read the five
messages as strictly as the others, but what they carry of the record: a
part's `head` and a seal's `end` go through `readConversationRecordHead` and
`readConversationRecordEnd`, and a part's own fields are read the same way
(left out when unnamed), so a newer host's or runner's field never refuses a
batch. The events and the documents are not opened: the documents are read
when the record is put together, where one the record's reader cannot keep is
left out and named, so no batch is refused for a document. A batch's reader
refuses a first batch with no head, a head in a later one, a head whose
`threadId` is not the batch's `sessionId` (a session host's thread is its
session's: so a batch can only ever start its own session's record), a later
part that holds nothing, a `sessionId` longer than
`CONVERSATION_RECORD_ID_MAX`, a seal numbered 0, and a batch over
`CONVERSATION_RECORD_BATCH_MAX_BYTES`: the socket's frame limit, counted as
`conversationRecordBatchBytes` counts it (the message's JSON in UTF-8, which a
runner measures every batch with).

**Judging the next one** (`judgeConversationRecordMessage`). The cell holds,
per record, a `ConversationRecordCopy` (`held`: how many messages, so the next
is numbered `held`; `bytes`: what its batches take; `sealed`, by the runner's
seal or by the cell itself, which leaves `held` as it was), starting from
`EMPTY_CONVERSATION_RECORD_COPY`, and judges each message it reads against it.
For a message below `held` of an unsealed copy it hands the judge the message
it holds there (compared as JSON, whatever order a database keeps its keys
in); a sealed record needs none, so the cell may drop its batches once the
record is put together. The step says what to do and what to answer:

- `keep` the next one (`held`): keep it with `copy`, the copy that holds it, in
  one transaction, then send its ack;
- `repeat`: the same content under a number the copy holds, or any message
  below a sealed record's last, which is not compared; keep nothing, and send
  the ack of the last message held;
- `ahead`, a gap: a message past the next; keep nothing, and send a resend
  from `held`;
- `refuse`, with a reason that names the field: a repeat with other content (a
  message under a number the copy holds that is not the one it holds: another
  part, another end, a batch where a seal is, a seal where a batch is, which
  leaves batches missing), anything at or past a sealed record's next number
  (a batch or a seal after the seal), and a batch that would take the record
  past `CONVERSATION_RECORD_MAX_BYTES` (32 MiB, its batches together: what a
  browser reads back whole to show an ended conversation). Keep nothing more,
  send the refusal, and seal what the copy holds with `sealWith`: `too-large`
  for the cap, `unfinished` otherwise, nothing for a record sealed already or
  one that holds no batch. Keep `copy` with the seal, in one transaction: it
  is sealed when `sealWith` is set, so a message still in flight is judged
  against a sealed record (acked below its last, refused past it), never
  answered with a resend and sealed a second time at the next `hello`. A
  runner never sends a batch past the cap: it stops the copy and seals the
  record `too-large`.

**Putting it together** (`sealConversationRecordParts`): the parts of the
batches the cell holds, in order, and the end (the seal's, or the cell's own),
make the record, through `sealConversationRecord`: the first part's head,
every part's events and documents one part after the other, a document the
reader cannot keep left out and named by its place among the record's
documents (`droppedAppDocuments`). Refused when there is no part, when the
first has no head and when a later one has one.

**A record's documents' bytes** are gathered by hash from every part's
chunks (`gatherAppDocumentTexts`: each document's chunks numbered from 0,
once each and in order, no more than
`CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES` together; anything else leaves
that hash with no text), and the seal takes a `documentProblem`
(`AppDocumentProblem`, asked once for each entry the reader would keep, in
order, so it may count what it kept): the cell's is `keepAppDocuments`'s,
which, with its own SHA-256, leaves out a document whose bytes did not come,
did not come whole, are another length than its entry says or whose digest is
not its hash (`appDocumentBytesProblem`'s check, each hash's text measured and
hashed once however many entries name it), and any entry past
`CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX` (1,000) entries or
`CONVERSATION_RECORD_APP_DOCUMENT_CONTENTS_KEPT_MAX` (100) distinct documents,
naming each in `droppedAppDocuments`, so its tool shows as a plain row and the
record still seals. t3 saves a fresh document under a new id on every call of
an app's tool, so twins (entries of the same bytes) are normal: the cell keeps
each kept document's bytes once beside the record (`kept`), as a blob named by
its hash that every entry of those bytes refers to. The runner
never changes a chunk (a scrub would change the bytes): one that holds a
secret, or that joined to the end of the one before it does, is left out, so
the document never comes whole and is left out too.

**Where a copy stands** is a `RecordCopyPoint` (`src/conversationRecordCopy.ts`):
`held` (how many numbered messages the cell holds, so the next is numbered
`held`), `bytes` (what those batches take), and `events` and `appDocuments`
(how many record-event and record-app-document lines they carry). A record is
always the thread's first events in order, so counts name the point without
the cell opening an event: a host told to print again from a point skips that
many events and documents. `pointAfter` moves a point by a batch the cell
keeps (`held` + 1, the batch's bytes, its part's events and documents), and
`readRecordCopyPoint` reads one strictly: whole numbers from 0, `bytes` within
`CONVERSATION_RECORD_MAX_BYTES`, and `held: 0` means nothing else is held, so
any other count above 0 is refused, as is a held batch that takes no bytes.
Chunks are not counted, because a point is where a takeover's host prints
from, and a document's chunks are never printed again: printing them again
could carry a secret split across two chunks, which only the runner that read
the chunk before could have caught. So a document whose entry the cell holds
but whose chunks did not all come before the takeover never comes whole: the
seal leaves it out and names it, as any document whose bytes did not come
whole, and its tool shows as a plain row.

**The order the sides deploy in.** The side that reads goes first, in each
direction ("The pool's calls"): for batches and seals, which the cloud app
reads, the cloud app; for the cell's answers to them, which the runner reads,
the runner; and for the host's lines, which the runner reads, the runner
before the host (which prints them). A runner older than its host's record
reads a newer head or document field and leaves it out, so the record it
copies does not hold it; deploying readers first covers that. A newer kind of
record line is one an older runner's reader refuses, which ends its copy
(`copy-fell-behind`), so the runner goes before a host that prints one.

## The pool's calls

A pool's runner and the cloud app speak over HTTPS, not a socket
(`src/pool.ts`, the design "Cloud · Design: Shared runner pools",
https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38).
Each reader is strict like the others, and a reason names a field or a
parameter, never what it held.

- **Who reads what.** The cloud app reads what the runner sends: the long
  poll's query (`readWorkQuery`; `workQueryParams` writes one, its inverse) and
  the calls that carry a lease (`readLeaseCall`, `readUpdateCall`,
  `readBatchCall`, `readSealCall`). The runner reads what the cloud app answers:
  the work (`readRunnerWork`) and the answer to a batch or a seal
  (`readRecordAnswer`).
- **The claim and the renewal** are the cloud app's answers, and **the host's
  follow request** is the runner's request to a session's host.
  The runner reads the claim (`readSessionClaim`, given the session the route's
  path names): the new `lease` and when it runs out (`leaseExpiresAt`), the
  `start` whole (read as `readCellMessage` reads a `session.start`, and for
  that session alone), the workspace's `modelKey` (`isModelKey`: 8 to 512
  characters of visible ASCII), the `gitToken` (a `GitToken`) or `null`, null
  exactly when the start names no repository, and for a takeover the sandbox
  id, when the session started (`startedAt`) and where the copy stands
  (`copy`, a `RecordCopyPoint`, null when the cell's record is sealed already,
  so the new runner copies nothing). Times are whole seconds since the epoch,
  above 0. The runner also reads the renewal (`readRenewal`): when the lease
  now runs out, `stop`, and a fresh `gitToken` when one is due (absent when
  not, never `null`). The host reads the follow request (`readHostFollowRequest`:
  `type` `follow` and `from`, the point to print the record again from). **No
  reason quotes the model key or a token**: a refusal names a field.
- **The query** is `runnerId`, `slots` (a whole number from 0 to
  `RUNNER_SLOTS_MAX`, 1000), `harnesses` (known harnesses, comma-separated,
  each once, at least one) and `takeovers`, which is `1` or left out. A
  parameter whose value is `undefined` counts as absent, and one the protocol
  does not name is refused.
- **The work** is a `start` (`sessionId`, `lease`, `takeover`) or a `stop`
  (`sessionId`, `lease`). A session id is read as a record's is: not empty, at
  most `CONVERSATION_RECORD_ID_MAX` characters, no surrounding whitespace.
- **A call** carries `runnerId` and `lease` (a whole number from 0), and its
  message under `update` (with an optional `sandboxId`), `batch` or `seal`,
  read as `readRunnerMessage` reads it, so a record's parts are as lenient as
  on the socket. The reader takes the session the route's path names (trusted,
  never validated) and refuses a message that is not the expected type or that
  speaks of another session, so **a call about a session can speak only of the
  session its path names**. The cloud app's answer, which the runner reads, is read the same way
  (`readRecordAnswer` takes `record.ack`, `record.resend` and `record.refused`
  for that session alone).
- **The timing** is shared so that both sides agree: `LEASE_SECONDS` (90) is how
  long a lease holds after its last renewal, three missed at one every 30 s;
  `WORK_POLL_SECONDS` (25) is the longest the cloud app holds a long poll
  before it answers 204; `RUNNERS_ONLINE_WITHIN_SECONDS` (60) is how recently a
  runner must have asked for work for its pool to be online;
  `TAKEOVER_WITHIN_SECONDS` (600) is how long after its runner's last renewal a
  session can be taken over, the sandbox's own lease; and `OFFER_HOLD_SECONDS`
  (10) is how long an offered start waits for that runner's claim before it is
  offered to another.
- **The order the sides deploy in** goes by direction, since a reader refuses
  a field it does not know, so a new field reaches readers before senders. For
  what the cloud app reads (the work query and the lease, update, batch and
  seal calls) the cloud app goes first. For what the runner reads (the work,
  the claim, the renewal and a record's answer) the runner goes first. For the
  follow request, which the host reads, the host (its session template) goes
  before the runner that sends it.

## A folder's own settings

A conversation on the Mac loads its folder's own settings, hooks and MCP
servers only where the harness's CLI already trusts the folder (CON-203); the
machine host enforces it (`packages/host/AGENTS.md`, "Folder trust"). Desktop
main asks the person where the CLI does not, keeps the answer per folder, and
sends it with every open in that folder as `folderAnswer`, a `FolderAnswer`
(`yes` or `no`, `isFolderAnswer`). The open request itself is the machine
host's (`packages/host/src/machine/core/requests.ts`).

- **An open the host cannot decide without the answer** is refused `409`
  with a `MachineRefusal` (`{ error, question }`, read with
  `readMachineRefusal`), whose `question` is a `FolderQuestion`: `type`
  `folder-settings`, the folder's real path (`cwd`, links followed, which
  main keeps the answer by), the harness record (`harnessId`), and `loads`,
  what the CLI would load as the folder's own (relative paths, `..` for what
  it reads above the folder, at most `FOLDER_QUESTION_LOADS_MAX`, possibly
  none). Main asks the person, keeps the answer, and opens again with it.
- **Every other refusal** (`400`, `409`, `413`) is a `MachineRefusal` with no
  `question`: its `error` says why, in words.
- The readers are strict, as the others here, and every path in a question is
  on one line, so main and a view may show it as it is.

## Changing the protocol

The cell and the runner deploy apart and every reader refuses what it does not
know, so the side that reads goes first: add a field or a message to the
reader and its handling, then to the sender. Removing one goes the other way.
That order goes by direction ("The pool's calls"): the cloud app first for
what it reads (the work query, and the lease, update, batch and seal calls),
the runner first for what it reads (the work, the claim, the renewal and a
record's answer). A host and its runner deploy apart too (the host from the
session template), so the same order holds for the host's lines, which the
runner reads, and for the follow request, which the host reads. For a record,
that is the cloud app for its batches and seals, the runner for the answers
and the host's lines, then the host ("Copying a record out").

## Building and using it

Consumers import its build (`dist/`). `pnpm --filter @consola/runner-protocol
build` after changing it; Turborepo builds it before a dependent's tasks.

## Tests

A test sits beside its module. Each reader is tested on the value after
`JSON.stringify` and `JSON.parse`, with a case for every refusal.
