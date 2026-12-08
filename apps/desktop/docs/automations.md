# Automations

The desktop's automation runner (a lab, hidden by default) and the rules its `steps:` runs, factory folders, secrets and servers are held to.

## The Automation Engine

The automation runner is its own package, `packages/automation-engine`
(`@consola/automation-engine`, AGPL-3.0-only), because the same runner has to
run on the desktop, a headless runner and the cloud. So it imports no
`electron`, `node-pty`, `@xterm/*` or anything under `apps/`, and its
`boundary.test.ts` fails on any such import. Its core
(`packages/automation-engine/src/`) does no I/O: it imports no I/O module,
reaches no `process`, `fetch`, `require`, `XMLHttpRequest` or `WebSocket`
global, imports no test code, and its `index.ts` holds only exports. Node adapters (state files,
run history, the factory file on disk) live in its `src/node/`, the one place
allowed to touch the machine. The desktop is one host: it implements the
engine's ports, and `src/main/automations/engineViews.ts` maps its records
onto the package's narrow views. `src/shared/automations.ts` re-exports the
runner's types, type-only, so the renderer never loads the engine's runtime.
Beside it, `packages/factory-spec` (MIT) holds the `factory.yml` schema,
parser and Run record that every runner shares.

## A Steps Run Works in a Checkout of Its Own

A `steps:` run on a pull request or issue never works in the Inbox's worktree
for it. It gets a second, detached worktree per item beside that one,
`<repo>-pr-<n>-automation` (`WorktreeService.automationCheckoutPathFor`),
reset to the item's head each time a run prepares it. Nothing is reset until
`assertOwnAutomationCheckout` proves the folder is that linked worktree of the
clone (not a symlink, not the clone, not the Inbox's worktree): a reset
anywhere else would destroy someone's work. Once a full-tools session was
launched there, running or not, Consola never moves it again, for the same
reason an automation's refresh leaves a trusted worktree alone (above).

An entry with `checkout: { repo, branch }` gets a checkout of its own per run
instead: `~/.consola/worktrees/<repo>-run-<8>/`, a `git clone --shared` of
the person's clone whose git folder is `~/.consola/run-git/<repo>-run-<8>.git`,
outside the checkout, so no step's sandbox can write it (in a linked worktree
a sandboxed shell can move the clone's branches; in a git folder of its own it
could plant replace refs and grafts); the checkout holds only a `.git` pointer
that neither the sandbox nor the file tools may rewrite (canary rows 47 and
30). `origin` is the real remote, the branch the one the run cut. Consola
makes it before the first step (`makeRunClone`, under the folder's lock; a
make a quit cut short is made again by the next start or a Retry, `again`,
only when the run's record claims that very folder with no commit, no other
run's names it, both folders are real folders and the git folder names no
other run), ends the step's own
processes and commits after every agent step, checks commands leave nothing,
and resets to a step's `before` for a retry (`engine/node/runCheckout.ts`),
always naming `GIT_DIR` and `GIT_WORK_TREE` for its own git, with no global or
system config, replace refs and grafts off, and `gitFolderProblem` and
`treeProblem` before every write. Neither variable reaches a step's shell, a
session or a command (they would make `git clone` refuse and aim git in any
other repository at the run's clone): a step's git finds the folder through
the pointer, so `gitFolderProblem` also runs before every spawn there, and a
changed folder starts nothing. A session open there holds the run before its
next step. `--shared` borrows the person's objects: a `git gc --prune` in
their clone can break a run's checkout, most likely one parked at a gate.
Consola's commit runs no git filter, so a changed Git LFS file is committed
as its content, not as a pointer.

An agent step's tools (`steps/stepTools.ts`) are scoped by the calling
session's provenance (run, step and attempt), resolved again on every call and
never taken from a tool's arguments. Writes are refused once that attempt is
not the step's running one, or the step recorded a different session.

A `run:` step's command gets values only as environment variables: `{{` is
refused in `run:`, and `env:` refuses the names and prefixes that make a
program run a value (`REFUSED_ENV_NAMES`, `REFUSED_ENV_PREFIXES`). Its intent
(`intentAt`) is written durably (`RunStore.updateDurably`) before the spawn, so
a quit mid-command is known after a restart. Such a command is never re-run
automatically: the restart fails it as interrupted, and Retry warns before it
runs again.

## What a Write Step Is Held To

An agent file's `tools: edit | write` needs `environment:`
(`environments/<name>.yaml`, `host` or `sandbox`) and a run's own checkout.
`ClaudeDriver` compiles it (`claudeWriteAgent.ts`) into `--restricted` and one
`--settings` holding `sandbox` and `allowedMcpServers` (attention hooks on
`host` only: the sandbox's proxy refuses them, canary row 39, so a sandboxed
step shows no live attention); the session's policy and grants are immutable
and replayed on every launch. A sandboxed session gets `sandboxSessionEnv`'s
allow-list, and no session with a policy gets the bound account's token
(`borrowProviderToken`). The shell may not read `denyReadList`: the credential
files and folders, each agent CLI's default profile (`~/.claude`, `~/.codex`,
`~/.gemini`), Consola's data (`userData`, the factory root) and every
harness's effective profile. Those are files: Git's osxkeychain helper, `gh`
and Claude keep their sign-ins in the keychain, which the shell still reaches
(row 49), and the card says so (`KEYCHAIN_SIGN_INS_SENTENCE`). `sandbox` is refused on a harness whose own or managed
settings set `sandbox` (`sandboxSettingsProblem`), and off macOS. It is
checked by `scripts/claude-steps-canary.mjs` rows 29–50 on a CLI version
change, never at run time.

The sandbox holds the shell only; the file tools are held by `--restricted`
(they read and write only the checkout and refuse `.claude/agents`,
`.claude/skills`, `.husky/` and `.git`, rows 30 and 44,
`FILE_TOOLS_DENY_CHECKED`; whether they follow a link out of it is row 50's,
not yet seen, `FILE_TOOLS_LINKS_CHECKED`, and the card says so). A link a
step leaves that leads out of the checkout (`linkLeadsOut`: an absolute
target, a `..` above it, or a chain that ends outside) fails the step, so
none reaches a later step; and what a step changes among the paths agents and
CI read (`.claude/`, `.github/`, `CLAUDE.md`, `.gitattributes`…) is flagged on
the run page (`flaggedPaths`). Not contained: the shell's reads of other
files, the keychain service (`security` reaches it, row 49), the temporary
folder all sandboxed Claude shells share (`/tmp/claude-<uid>`), other CLI
versions and other OSes. `git clone` and `git init` do not work in a sandboxed
shell (row 37). Its package managers read no `~/.npmrc` (denied): pnpm and npm
fall back to their defaults, so a private registry needs an `.npmrc` in the
checkout and its host in the environment's `network:`. Their caches sit under
`.consola-cache` (`npm_config_store_dir` for pnpm 10, `pnpm_config_store_dir`
from 11), but pnpm 12 locks its store in `/tmp/pnpm-store-operation-locks-<uid>`,
outside what the sandbox lets the shell write, so its `install` fails there.
That was seen with `sandbox-exec` (pnpm 10.28.2 and 12.21.0), not yet through
the CLI's own sandbox, which row 29 asks.
Consola ends only a step's own processes (its CLI's group, and the descendants
recorded as its turn ended, while their start time matches) and never signals
another; a process an agent backgrounds is in neither (row 48), so it is found
by its working directory, and any process outside Consola's sessions left in
the checkout fails the step. A step's full-tools continuation waits for its
run to end, and an item step's forks into `<repo>-<type>-<n>-continue-<8>`.
Once a full-tools session was launched in a run's own checkout, running or
not, Retry refuses until that session is deleted (`fullToolsSession`):
Claude trusts the folder for it, as for an item's checkout (`worktreeHeld`).
Rerun the canary's rows 29–50 after every CLI upgrade, and record the version
in `SANDBOX_CHECKED_ON_CLAUDE`.

## A Run Parks at a Gate

A `steps:` run that reaches a `gate:` step, a loop's exhaustion gate, or a
declared retry's wait is `waiting`: started, open and live, with no process
and no slot. It still holds its item, so a new revision is held for after it
(`openStates` reads it as `working`), and its checkout (`checkoutHeld`, by its
record: `holdsWhileWaiting`), so another run on the item waits, naming the
gate (`RunRecord.waitingFor.gate`). Only a person answers a gate: the renderer
calls `automations:answer-gate`, and no MCP tool, conductor tool or step tool
reaches `answerGate` (`gateAnswerers.test.ts`). Answering accepts nothing and
approving a run answers none of its gates. A restart changes no `waiting` run
and leaves a loop's `repeat` row as it was; the engine raises each gate's
notification again, and a retry wait whose time passed runs at start. A loop
is one row of its own plus its steps' rows in record order (`flatSteps`), each
round a new attempt carrying `round`; read an entry's steps through
`leafSteps`, never `automation.steps`, or a step inside a loop goes unseen.
Only what cannot have acted retries by itself (`steps/retry.ts`): the
validator refuses a step's `on_failure` on a step that may have acted, and an
entry's `on_failure`, accepted on any `steps:` entry, is decided when its run fails
(`entryMayRetry`: it starts again only if nothing in it acted). The budget is
checked at every step boundary, and an agent step's first unattended turn in
a run with a budget gets `--max-budget-usd` for what is left (canary row 40).

## A Step's Turn Reports Itself

A step's unattended turns run with `--output-format stream-json`: the driver's
reader parses it (`createTurnReader`) and `TerminalService` shows Consola's
lines instead (notice, tool calls, non-JSON lines, summary), so never read such
a turn from its pane. A non-JSON line loses every escape and control character
and is marked as the CLI's (`formatCliLine`), so it can neither repaint the
pane nor pass for Consola's dim lines. Only Ctrl+C reaches the CLI (the PTY
echoes other keys into the stream), what Consola quotes of the report goes
through `oneLine`, and the report stays in main. The engine decides failure,
cost and the reminder's cap from `TurnReportView` (`steps/turnReport.ts`). It
checks the servers an agent grants against the turn's `init` as it is printed
and again at the turn's end, so a turn whose `init` never arrived never
completes a step that grants one. A cap counts one launch's turns: a resume
after a quit runs under the step's `max_turns` again, a reminder cut off by a
quit under the reminder's own cap. Attention never reads the
pane's prose: `working` is the turn's own status, a question comes from hooks
and non-JSON lines, a limit from `StopFailure` and the stream (OR'd into
`limit-notice`). The reopen is a plain resume: no stream-json, no `--max-turns`.
Extra args setting `--output-format`, `--input-format` or `--max-turns` refuse
steps. Rerun `scripts/claude-steps-canary.mjs` after every CLI upgrade.

## The Factory Folder Applies as a Unit

A workspace's factory is its folder (`factory.yml`, `automations/`, `agents/`,
`skills/`), polled by `FactoryFolder` (engine `node/`) and parsed only by
`parseFactory`, which resolves references across files (`parseFactorySpec`
reads a lone `factory.yml` and refuses `agent:`). `decideApply` decides what
runs: from the first clean read on, any issue, or a changed entry whose agent's
harness the host refuses, keeps the last applied version running (per folder in
`<userData>/factory-applied/`, read once per workspace; the entry as written
shows it). A removal always applies, recomputed at each read; machine state is
a per-entry problem, never a rollback; a folder never applied cleanly applies
entry by entry. A step's agent travels in `RunDefinition.agents`: the host
launches on its harness with `--model`, refuses one gone since apply, and a
reopen takes both from the record. New entries go to `factory.yml`, a replace
where the entry lives; an agent's servers and skills are its driver's to
compile (below); Open shows only the folder's own files, as text. Canary rows
16–19: `--model`.

## An Agent's Servers and Skills Are Compiled by Its Driver

An agent's `mcpServers:` and `skills:` reach a step only as its driver compiles
them (`compileAgent`, pure) or refuses them in words. A harness's servers are
asked of its CLI (Claude: `mcp_status`, from home), never read from its files,
and cached per launch identity (`McpServersCache`, main); a failure stays until
**Check again**, on every entry it stopped. On someone else's pull request or
issue (an `item` checkout) only claude.ai connectors: the person's own server
could start, or run its sign-in helper, in the author's checkout. Claude's
grants: one `--settings` (hooks, `allowedMcpServers`: stdio by name, remote by
URL), strict dropped only for a connector, narrowed `--allowedTools`, a plugin
dir in the attempt's folder (`--add-dir`, `Skill`, a deny rule per other skill
the CLI lists, asked each launch where the session runs). `Session.grants` (not
in `allowedSessionUpdates`) replays them every launch; skills are copied at
fire, re-hashed at launch and in the plugin built from them, and a reopen
loads that plugin only while it still holds them; `init` must show each
granted server connected, and no server but those and Consola's own. A
step's session keeps its harness while its run is open (provenance and run
record, not `attention.holds()`), then loses its grants. "Reads text other
people wrote" marks runs that carry an item. A card names a whole server's
tools: Allow from the last answer, a run's approval from its definition,
which keeps the answer the run was made with (`knownTools`, never a grant).
Both show each skill's `SKILL.md` as what they accept holds it: Allow the
version's, a run's approval its own copy's. Canary rows 20–28.

## Secrets Are Names; Bindings Are the Runner's

A file names a secret, never its value or where it lives: `secrets:` on a
`run:` step or on a poll's check command. Each runner binds the name per
workspace and factory (`personal` until factories arrive); the desktop keeps
the binding in `secret-bindings.json` in Consola's state folder, as a
reference only (`keychain:<service>/<account>`, `op://…`, `env:<NAME>`), never
in the factory folder, a harness record or workspace settings. Where a name is
bound is not part of the version, so a rebinding never asks for approval again;
it shows where the name is used (Settings › Secrets, the cards), and a poll
whose check uses it baselines rather than firing every item.

- **Unbound is the entry's problem**, never the folder's: `needs … bound on
  this Mac (Settings › Secrets)`, decided last, after everything else about
  the entry (`resolveAll`'s last line). A save never refuses for it, and
  binding brings back the entry, version and acceptance it had.
- **A run reads every value it will use when its next step is let in to start
  and it holds none** (`startWaiting`, `RunSecrets`), all at once, never
  before a turn that resumes in its session after a restart. It holds them
  only while its status is `running`: `broadcastRun` drops them, and
  `syncWorkspaces` for a deleted workspace's runs. A failed read fails that
  step before it starts. A check reads its own before each check.
- **Each command gets only its own names**, as environment variables, after
  `env:` and before `CONSOLA_*`; never a template path (`{{secrets.X}}` is
  refused), never a command line. No agent is given a value, and an `env:`
  binding hides nothing from a host agent or from a command that does not
  name it: both start with the whole login environment.
- **Every value's printed forms** (`maskFormsOf`: raw, its lines with and
  without a closing CR, JSON-escaped, percent-encoded, base64 at each
  alignment) join the mask list every command and check already uses, so
  logs, `command.json`, outputs, errors and a
  check's status line are masked by the code that masks the bound account's
  token. Consola rewrites a command's `$CONSOLA_OUTPUT` masked as it ends,
  its step ended or not. One a quit or a crash cut off cannot be masked, as
  its values went with the quit: the next start empties it before anything
  reads it (`emptyCutOffOutputs`). A file the command writes under a name of
  its own stays its own.
- **The engine core sees names, labels and fingerprints** through
  `SecretsPort`, never a reference, and spawns no reader. The desktop reads
  `/usr/bin/security` by absolute path and `op` by the path kept when the
  person bound it, both named only in `secretPrograms`, which in a test run
  answers the stubs `CONSOLA_E2E_SECURITY` / `CONSOLA_E2E_OP` name, or
  nothing. No test reads the person's keychain or 1Password.
- **No IPC member carries a value**: `secrets:list` carries names, labels,
  times and uses, `secrets:bind` a reference. No agent binds, and no Consola
  tool reads, writes or lists a value, a reference or a label. A failed read
  is worded twice (`readSecrets`): the person's words say where the name is
  bound and why; an agent's (`told`) say only which name and that it is
  bound, since a label is a reference and a reason can name one. `list()`,
  which `list_automations` returns whole, carries an agent's; only the
  person's panel (`snapshot`) has the person's.

## A Factory's Servers Are the Engine's

`factory.yml`'s `mcpServers:` defines servers that only a `uses:` step calls.
They are a namespace apart from an agent file's
`mcpServers:`, which name the harness's own servers: the same name in both
places is two servers. A factory server starts only for a call or for a
person's **Check server**, never when the folder applies, and never before a
person allowed the entry's version (or approved the one run an agent asked
for, which accepts nothing).

- **Per call, as the person.** A stdio server starts for each call, in an
  empty folder under `<userData>/mcp-calls`, with the allow-list
  (`SERVER_ENV_ALLOW_LIST`), its `env:` and its secrets as its environment,
  and nothing else of the login environment. Its process group is recorded
  durably as it is spawned (`call.server` on the step's record, or
  `mcp-server-groups.json` for Check server), ended after the call with its
  descendants found by parent id, and ended at the next start when it is
  still that process (`endServersLeftRunning`, which compares the `ps` start
  time first).
- **A card shows a server's definition in full, never a value.** The
  approval card, the Allow card, the page and Check server's dialog show its
  literal `env:` pairs and headers as written (`ServerFacts.env`, `headers`),
  a header made from a secret as its template (`Bearer ${TRACKER_TOKEN}`):
  the credential heuristic misses some literals, and the person sees them
  there. `ServerFacts` is made from the definition alone, so a secret's value
  never enters it, a view or IPC.
- **A call's order, and its two durable writes.** Render `with:`, reach the
  tool (start or connect, initialize, list, check the arguments and the
  declared outputs), write `call.json`, record the intent, send, record the
  answer, then the outputs, the settle and the close. The intent is written
  before the send and the answer after it; anything that fails before the
  intent says `Nothing was sent.`
- **A call is in the command lane, and the line waits only for its start.**
  `startCall` marks its step running and keeps its handle before anything is
  awaited; the call then runs on its own and its end settles it, as a
  command's does, so a slow server holds up no other run. Only a dry run's
  report is awaited, since its preview runs while the step is still queued.
  A throw past the call's own handling fails its run (`callThrew`).
- **After the send, only a result without `isError` says what happened.** A
  timeout, a stop, a closed connection, an unreadable or oversized answer and
  an `isError` result all read "may or may not have happened", and nothing
  calls again by itself: a quit fails an interrupted call, and Retry warns
  first.
- **The adapter** (`node/mcpClient.ts`) sends and lists with
  `client.request`, never `client.callTool` or `client.listTools`; reads a
  JSON-RPC error answer as an `isError` result; refuses every redirect with
  its own `fetch`; declares no capabilities; ends a server's group at once on
  a quit; offers only the transports its platform can
  (`McpClientPort.transports`); and is the only file that imports the SDK
  (`boundary.test.ts`).
- **After a call's intent, nothing is written once its run has ended**, and a
  write that fails says what may have happened, never `Nothing was sent.`
- **Every automatable Consola tool says what each argument does** (`prompt`,
  `selector` or `data`: `ToolDefinition.roles`, which the registry requires),
  and a `prompt` or `selector` argument takes only trusted values.
  `run: { tool }` runs on the executor's in-process branch, with its parse,
  hash, modes and previewed plan unchanged.
- **No test starts a server but the repository's stubs**, and a stub's
  controls are its arguments, never environment variables, which a server's
  allow-listed environment drops.
