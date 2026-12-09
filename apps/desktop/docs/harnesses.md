# Harnesses

A harness is one configured agent CLI. How drivers launch it, how a session moves to another, and how Consola asks what it can do.

## Harnesses Are Launch Descriptions

A harness is one configured agent CLI: a binary path, a config directory, and
extra arguments. Consola coordinates CLIs rather than embedding them, so a
harness never holds a credential — pointing one at its own
`CLAUDE_CONFIG_DIR` is what gives it a separate login, history and transcripts.

Everything CLI-specific about a terminal lives behind `HarnessDriver`
(`src/main/drivers/`). Supporting another CLI in a terminal means adding a
driver and registering it; nothing in `TerminalService`, `ipc-handlers`, or the
renderer should branch on a driver id.

The drivers are for CLIs that run in a terminal. A conversation on the machine host never goes through one: main hands
the host the harness record whole (`machineHarnessRecord`), and the host's
harness packages drive the CLI. A driver still serves:

- **Every terminal session**: those made before conversations moved to the machine host, which stay
  terminals until closed, and those main still launches itself (work items,
  `consola_start_session`, forks, conductors, steps). Each uses the whole
  interactive half: launch and resume, attention hooks, the working directory,
  first prompt and title, the model read from a transcript, usage-limit
  notices, and the harness switch.
- **A new session the host cannot run**, which main keeps a terminal: on a
  harness the host does not register (`MACHINE_DRIVERS` names Claude and Codex;
  Antigravity is not one), or while the app has no host or it is failing.
- **Every harness, whatever its sessions are:** the health probe (Settings ›
  Harnesses, the harness switch), the capabilities probe ("Ask the CLI What It
  Can Do"), the usage-limit read, which a conversation's stop asks too
  ("Usage Limits Are Asked of the CLI"), and the title call that names a
  terminal session ("Session Names").
- **Steps**, which no longer get new work: the turn reader, the write-agent
  compile, `compileAgent`, `probeMcpServers`, `stageSkills`.

A renderer surface that needs a terminal or a CLI's transcript asks whether
the session is a conversation (`onMachineHost`), never which driver it runs.

Two invariants are load-bearing:

- **A session's harness is fixed for its conversation.** A terminal
  session's transcript is written inside that harness's config directory, and
  `--resume` only finds it there; a conversation on the machine host runs on
  that harness's instance there, and is never offered a switch. A session's
  model is fixed the same way and for the same kind of
  reason: it is replayed on every relaunch, so a later edit would move a
  conversation onto a different model part-way through. Both are kept immutable
  by being absent from `allowedSessionUpdates`, not by validation. So is a
  session's `toolPolicy` (`read-only`, `edit` or `write`, set only on a
  session an automation starts): main replays it from the record on every launch, `TERMINAL_CREATE`
  included, and each driver enforces it with its CLI's own flags or refuses to
  launch. The one way the harness changes is a harness switch (see
  below), which gives the session a new conversation on the new harness in
  the same move; the tool policy survives a switch unchanged. The model
  changes that way too, with one exception: a conversation on the machine
  host has the composer's model picker (`ConversationPane`, conversation-ui's
  `ModelPicker`), which sends the person's pick with their next message, a
  model of the thread's own provider instance only (the host refuses any
  other, `otherInstanceNamed`), with its thinking level and, where the model
  offers them, its speed and Ultracode (Claude's Fast mode and Ultracode, read
  from the model's option descriptors, never a driver id). The host keeps it
  on the thread, which a reopen follows as recorded; the record's `model`
  stays the one it opened on, never written. The renderer remembers the pick
  by harness (`newSessionPicksStore`, on localStorage): a conversation with no
  messages yet sends it, options included, with its first message. It
  remembers the New session dialog's harness by workspace too, for the dialog
  and a quick session, until the workspace's default changes; what main
  launches itself stays on the default.
- **Deleting a harness archives it.** The record has to outlive removal, or
  every conversation started under it would resume against the wrong profile.

A harness that pins nothing resolves exactly as Consola did before harnesses
existed, ambient `CLAUDE_CONFIG_DIR` included. Keep that true: it is what the
built-in harness and every migrated session rely on.

## Switching a Session's Harness

A terminal session can carry on with another harness in the same tab — a
harness that hit its usage limit, another CLI taking over (`harnessSwitch/`).
A conversation on the machine host cannot: it has no terminal to move, and
its CLI keeps no transcript under its id to carry, so its menus offer no
switch (`offersHarnessSwitch`, which the sidebar's menu and the usage-limit
strip both read), and main offers it no harness, in the preview or the switch
(`CONVERSATION_STAYS`). A new session on the other harness is the way on. The
conversation travels the best way the two drivers allow, and
`planHarnessSwitch` is the only place that decides, from which optional
driver methods exist — never from a driver id:

- **Native**, between harnesses of one driver whose CLI can fork:
  `transplantConversation` makes the conversation findable under the target
  (Claude copies the transcript and its sibling folder into the target's
  identically named project folder, never overwriting), then the target
  launches with `forkFrom`. Nothing is lost. The copy is verified before
  anything changes, since a fork of a missing file fails. A driver offering
  transplant must honour `forkFrom` (contract test in `toolPolicy.test.ts`).
- **Handoff**, across CLIs or within one that cannot fork: the source
  driver's `readConversation` is rendered to a markdown document under
  `<userData>/handoffs/<session id>/` (removed with the session, since later
  handoffs point back at earlier ones), and the target starts a fresh
  conversation whose opening prompt says to read it. Tool output is not
  carried, and the prompt says so.

A conversation that is there with nothing in it carries nothing, and the
target simply starts fresh. One whose transcript cannot be found is refused,
never taken for empty: a session that ran somewhere its harness record does
not point would otherwise come back blank, as if its history were lost. The
renderer and main translate a harness into launch fields with the one
`launchFieldsFor` (`shared/harness.ts`) for the same reason — a built-in
harness given its own config folder keeps its conversations there, and every
reader has to look there too.

`WorkspaceService.switchHarness` is the one writer of `harnessId`; the record
it leaves is `switchedSession`'s. It moves `claudeSessionId` with the harness,
drops `model` (a selector belongs to its harness) and `agentCwd` (the old
process's report), keeps `toolPolicy` — a target that cannot enforce it is
refused — and records what was left in `priorConversations`, each link naming
the conversation that took over (`continuedAs`). A handoff pins the name,
because a summary of the new conversation would describe the handoff.
`TerminalService.switchHarness` moves a live terminal in place, like
`startFreshConversation`: the instance, its pane and listeners stay, while
what attention knew of the old process is forgotten — a CLI without hooks
would never clear a held turn. The switch is refused mid-turn, but not at a
menu: a usage-limit notice is where it is wanted, and the switch stops that
process rather than answering anything. Conductors stay on their harness.

Claude writes a forked conversation only once its first message is sent, so
a switch nobody has spoken after yet leaves a conversation that is not there
to resume. Resuming still asks Claude first; when the resume fails, the
fallback that would start blank instead opens the conversation the way the
switch began it — the same fork, or the same handoff prompt
(`switchOpening`/`openingFor`, passed as `TerminalServiceOptions.opening` by
every launch path).

`HarnessSwitcher` orders it so the record never names a conversation nothing
started: everything that can refuse, or only writes artifacts nothing names
yet, comes first; then a live terminal is checked and moved right after the
record is written, while a session with no terminal is started on the target
first and its record written after.

## Ask the CLI What It Can Do

A harness's models are not Consola's to enumerate. The CLI answers an
`initialize` control request over stream-json stdio with its own `/` menu —
commands, agents, models, output styles and the signed-in account — before
running any turn, so the question costs no tokens and starts no conversation
(`drivers/claudeCapabilities.ts`). Consola keeps its models and account
(`HarnessCapabilities`); no view lists the commands, agents or output styles,
so none is kept (Codex lists its models, Antigravity runs only `agy models`).

The answer is scoped to the harness's config directory, not the working
directory: a repo's own `.claude/commands` never appears, so the probe runs
from the home directory and is cached per harness rather than per workspace.
That cache lives in the main process, because the probe starts a real process
and runs the user's `SessionStart` hooks — once per harness, not once per
window. Cache by what a harness *launches as*, never by its record id, and an
edited harness re-probes with nothing to invalidate.

Parse the response strictly. It is the CLI's own wire format rather than a
promised contract, so an unrecognised shape must throw: a plausible-looking
empty result would read as "this harness has no models". An answer with no
command list is such a shape, though its commands are not kept.

The probe is the harness's, not a terminal's, so it serves conversations on
the machine host too: the New session dialog lists its models for a session
that will be a conversation as for one that will be a terminal (main opens
the conversation on the model picked there), and the info panel shows its
account and model for either. A conversation's composer does not read this
probe for its menus: its `/` and `$` menus list what the host's
harness found in the session's folder (`server.refreshProviders`, the thread's
own instance and the folder's snapshot, which loads only what the person's
folder answer lets it: `nofolder-<id>` lists no project command or skill), and
its `@` menu the folder's files (`projects.searchEntries`), each through
`conversation-client`'s composer catalog (`@consola/conversation-ui`'s
`AGENTS.md`, "The menus"). Whatever the CLI runs for a command or skill sent
is the host's harness's business.
