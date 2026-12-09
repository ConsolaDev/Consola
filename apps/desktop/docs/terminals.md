# Terminals

A terminal session's PTY, its identity, and what Consola may type into it.

## Terminals Outlive Their Views

A PTY belongs to the main process and is keyed by `instanceId`. Unmounting a
session pane (switching tabs) tears down only the xterm view — the terminal
keeps running so background work continues. Only closing a session destroys it.
A conversation on the machine host outlives its pane the same way: the window
keeps its client connected, and the conversation runs on in the host ("Conversations
Run on the Machine Host").

A session's shells (the side panel's Terminal tabs) are PTYs of main's too,
one per tab, keyed by `instanceId` and the tab's terminal id, its number
(`ShellManager`, `terminal:2` is `'2'`). They outlive their views the same
way: hiding the side panel, switching sessions, Maximize, moving or dragging
a tab, and a window closing tear down only the view. Unlike the agent's PTY,
a shell also ends with its tab: closing the tab ends it (`shell:close`,
"The Side Panel Holds Tabs"), and deleting the session ends all of them. A
shell does not survive quitting: a remembered layout brings its Terminal
tabs back, and each starts a fresh shell when it is first shown.

Remounting repaints from `ScreenModel.snapshot()`, escape sequences that
reconstruct the current screen exactly. Do not try to reason about a TUI from
the raw byte stream: Claude paints with cursor movement and overwrites in
place, so recent bytes are not the current screen. Ask the `ScreenModel`.

A snapshot is exact only in a view of the size it was captured at, so it
carries that size, and `restoreScreen` lays it into the fresh view at that size
before the view follows its pane. Panes follow their container only once its
size has settled (`whenSettled`). Both guard one failure: xterm drops the rows
below the cursor when it shrinks, and Claude keeps its prompt's frame there,
so a view that shrinks and returns to the size the CLI already knows has lost
rows the CLI will never repaint. Its relative cursor moves then land typing
above the prompt.

Output crosses to a window only while that window has a view of the terminal
mounted: unmounting sends `TERMINAL_DETACH`, and `TerminalManager` sends
nothing more until the next mount, which repaints from the snapshot. Two
things make that exact. `ScreenModel.write` parses synchronously, so a
snapshot holds every byte main has received; and a view drops output that
reaches it before its snapshot does, since that output is in the snapshot.
What is sent is gathered for `OUTPUT_BATCH_MS` first: a PTY hands over 1 KiB
per read, so one repaint is dozens of reads, and a frame boundary between them
paints half of it. The replay goes into the view in slices (`REPLAY_CHUNK`),
because xterm never yields inside one write.

A fullscreen CLI scrolls one row per wheel report, and xterm sends one report
per wheel event whatever its distance. `tuiWheel` turns each event into the
rows it moved (trackpads 1:1 with the fraction carried, notched wheels on a
curve), while the program has mouse reporting on.

`@xterm/xterm` and `@xterm/addon-webgl` carry pnpm patches (`patches/`): WebGL
atlas fixes (page layout versions, merged pages capped at 4096, released
textures and contexts) and three scroll fixes in xterm. The runtime reads the
minified `lib/` files; each hunk is repeated in `src/` so the patch can be
read. Bumping either package means carrying the patch over or dropping what
upstream fixed.

## Session Identity

A terminal session's tab gets a UUID from Consola, which launches
`claude --session-id <uuid>` the
first time, then `--resume <uuid>` afterwards (`Session.hasStarted`). Reusing
`--session-id` for an existing session is an error, hence the two paths. If a
resume fails because the conversation is gone, `TerminalService` falls back to
a fresh session automatically — so never gate resuming on a local existence
check, Claude is the authority.

A session's conversation can be replaced without replacing the session. An
action set to start fresh (`WorkItemAction.conversation`), run in a session
that already exists, gives that tab a new `claudeSessionId` through
`WorkspaceService.replaceConversation` — one of the field's two writers,
which is why it is absent from `allowedSessionUpdates` — and
`TerminalService.startFreshConversation` moves the live terminal onto it.
Tab, harness, model, tool policy, checkout and linked item all stay. The
other writer is a harness switch (`WorkspaceService.switchHarness`), which
replaces the conversation and the harness together. Do not
reach for typing `/clear` instead: the Claude driver does not follow a
conversation change made inside the CLI, so the record would keep naming
the old conversation and the next relaunch would resume it. Both writers
are a terminal session's alone: a conversation on the machine host is offered
neither a work item's action nor a harness switch, and main refuses both for
it.

A conversation on the machine host (`onMachineHost`) is never launched with
`--session-id`. Its `claudeSessionId` is the host's thread id, which main
opens it by, and not the CLI's transcript id: the Claude SDK writes its
transcript under an id of its own. So nothing that reads a CLI's transcript
by that id (`ClaudeSessionIndex`, `readFirstPrompt`, `readCliNameSince`,
`readConversation`) reads a conversation, and each reader refuses one rather
than take "not found" for "empty": the empty-session reaper keeps it
(`mayBeEmpty`), so a settled conversation is shelved, never deleted;
Regenerate title and a harness switch are not offered for it, and refuse it
in words if a window asks anyway. Main follows its thread instead: its first message and the title the host generated
name it ("Session Names"), and its turns give it attention ("Conversations
Run on the Machine Host").

## Never Type Into a Confirmation Menu

Queued prompts are delivered only when the emulated screen shows an *empty*
composer and no confirmation markers (`CONFIRMATION_MARKERS`). Claude shows a
workspace trust gate on first launch in an unfamiliar folder, and typing into
it would answer it. Any future automated input must respect the same guard.
A harness switch's handoff prompt does: it is queued like any first prompt
(or passed as an argument to a CLI that takes one), so a target harness that
has never trusted the folder asks first, and the person answers.

A conversation on the machine host has no screen to type into, and nothing
is typed for it: the host asks about an untrusted folder itself (the folder
question, under "Conversations Run on the Machine Host"), and what Consola
would paste at a terminal's prompt (a Fix, a code selection's reference, a
page's screenshot) waits in its composer's draft for the person to send
(`pasteIntoComposerDraft`).

An automation's session never needs that guard for its first turn: it runs
non-interactively (Claude's print mode), with its prompt as an argument, so
there is no composer and no menu to type into. That happens only in a
session with a tool policy (`read-only`, `edit` or `write`), every one of
which launches `--restricted`, and each driver refuses it otherwise
(`SessionLaunch.unattended`): print mode skips the trust prompt, and
without `--restricted` it would load the folder's hooks and settings
unasked. The run lasts until that process exits. Continuing the session
afterwards is an ordinary interactive resume, still under its policy, where
the trust prompt is the person's to answer. Lifting the restriction means a
fork the person starts (`SessionLauncher.forkWithFullTools`), never an edit
of the session's `toolPolicy`.

A Consola tool marked `fullToolsOnly` is never offered to a read-only
session. And whatever `save_automation` writes or replaces gives up the
entry's acceptance, so it asks once before its next unattended run — even
when only its schedule changed, which a hand edit would not ask about. No
run an agent asks for (`run_automation`) ever gives it back: approving that
run runs it only (`acceptApproved`), so an entry is accepted only when a
person approves a run that really is unattended, or allows a poll.

An automation's run on a work item refreshes an existing worktree to the PR's
latest head only because its session is read-only. Claude trusts a folder per
path, so refreshing one the person already trusted would load the author's
newly pushed settings and hooks into a full-tools session with no trust
prompt. The worktree is one per item, so the refresh is skipped while any
full-tools session was launched there, running or not (`worktreeHeld`).

## Claude's Own Storage

`ClaudeSessionIndex` reads transcripts under `$CLAUDE_CONFIG_DIR/projects`
(falling back to `~/.claude`) — always honour that variable. Locate files by
probing each project directory for `<sessionId>.jsonl`; the directory-name
encoding is lossy and cannot be derived from a working directory. The
transcript is authoritative and `sessions-index.json` is a cache that lags.
The one write is `copyConversation`, for a harness switch: into another
config directory, under the source's own project-folder name, never over
anything already there.

All of this is a terminal session's. Consola reads no transcript of a
conversation on the machine host: the Claude SDK writes one under an id of
its own, never the session's `claudeSessionId`, and the conversation's record
is the host's (t3's SQLite file in its state folder), which Consola reaches
only through the host.
