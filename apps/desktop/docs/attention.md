# Attention, snoozes and usage limits

How a session's status is derived, and what may wake or hold it.

## Hooks Add to the Screen, They Do Not Replace It

This is a terminal session's. A conversation on the machine host has neither
a screen nor hooks: its thread says where its turn stands, and main follows
that instead ("Conversations Run on the Machine Host").

A driver with `attentionHooks` (Claude's) registers hooks through `--settings`
that POST to a loopback endpoint main owns (`attention/AttentionEndpoint`,
random port per launch, random token per terminal). They are one more input to
`deriveAttention` via `HookSignals`, never a status: the screen heuristic stays
as the fast path and `CONFIRMATION_MARKERS` must stay. Claude's
`permission_prompt` notification lags about six seconds and `idle_prompt` about
sixty; no hook fires at all until an interactive session's folder is trusted,
which is the trust gate's moment. What hooks add is what the screen cannot
show — a question that is no known menu (`PermissionRequest` fires on
AskUserQuestion within a model turn), a subagent waiting. The end of such a
question is not always a hook: Esc at a menu or an AskUserQuestion fires none
(no PostToolUse, since the call never ran, and no Stop after an interrupt), so
a person's key at a question the hooks hold open is followed by a look at the
screen, and the empty composer back ends that question
(`showsComposerAfterKeys`, `HookSignals.dismissed`). Branch on
`notification_type`, never on message text. A `Stop` listing `background_tasks`
is a paused turn, not a finished one — counting only tasks still `running`, and
only for `BACKGROUND_HOLD_MS`, since the payload cannot tell awaited work from a
dev server. Running `subagent` tasks are the exception: Claude waits on them
and takes a turn on each result, so the session reads `working` until a later
`Stop` reports none, with no bound. Only a `Stop` (or exit) ends the hold, never
a `working` edge: while Claude waits, its spinner stops but the agents panel
repaints about once a second, which the screen reads as turns. The OS notification follows the derived attention, not terminal status. Hooks use HTTP, not `mcp_tool`: a
Notification hook does not wait for an MCP server still connecting.

## Attention Reads a Steadied Status

`TerminalService` infers `working` from output flow: right for delivering a
prompt, too twitchy to file a row by. Everything that decides attention
(`SessionSource`, `TurnActivity`) hears `SteadyStatus` instead, which holds
back the two changes that are usually noise: a `ready` inside a turn
(`DROP_HOLD_MS`) and a `working` after the CLI said the turn was over
(`UNTURNED_WORK_MS` — a background agent's tool calls paint in bursts the
screen reads as turns). `HookInputs.turn` says which side of a turn a change
is on; without hooks only the drop is held. `needs-attention` and `exited`
are never delayed, and prompt delivery and the renderer's terminal status
still read the terminal's own. A conversation on the machine host has no
screen and no hooks: its thread says exactly where its turn stands, so its
status reaches the same receivers unheld (`ConversationAttention`, under
"Conversations Run on the Machine Host").

A row sits in the section its attention says, the open row included: pinning
a stopped row under Working made the section state something false. The
sidebar's own softening is the same for every row (`workingExits`, the shift
guard).

A menu is looked for when output pauses, and again shortly after the person
types into one (`ANSWER_RECHECK_MS`): a turn that goes on after its answer
never pauses, so without that it read as waiting on the person to its end.

## Snooze Is Derived in Main, and Never Hides a Question

A snooze is four ledger fields (`snoozedUntil`, `snoozedAt`, `snoozeReason`,
then `wokeAt`/`wakeCause` once it ends), not a field on `Session`: a click must
not fsync the workspace list. `deriveAttention` reads `snoozed` from them and
the clock, beating every status except an open run that holds the session.
The renderer never computes it; snooze views ride the attention push
(`AttentionChange.snoozes`), so windows cannot disagree. The push also
carries the ledger record of each session whose attention changed
(`AttentionChange.records`, null once removed), so a session made after the
window read main's snapshot still counts its Working time from the turn's
start (`lastActiveAt`).

`Snoozer` (`main/attention/Snoozer.ts`) is the only writer of those fields. It
snoozes a conductor's whole tree (only a root is offered), and runs one timer
through `armAt` (`wakeTimer.ts`), which hops at most a day, because a
`setTimeout` past 2³¹-1 ms fires at once. Every main timer for a wall-clock
time goes through `armAt`, and is re-checked on `powerMonitor` `resume`. A
snooze that ran out while Consola was closed wakes at startup, before the
first auto-settle sweep.

A snooze can never hide a new question. `SessionSource` calls the Snoozer on
every edge into `needs-attention` (screen or hook) before anything derives, so
the wake is written first. A question already open when the person snoozed
stays snoozed ("ask me later"); an agent may not snooze one at all. Finishing
work, opening the session, a queued prompt, a paste and an agent's prompt
never wake it. Only the person's keys on `TERMINAL_INPUT` do: Enter,
or a key pressed at a question that then goes away; in a conversation, a
message the person sent from its composer or a request they answered
(`personActed`), never an agent's or an app's message. A conversation's new
question is an edge into `needs-attention` like a screen's, so it wakes the
snooze first too. Snoozing never touches a
PTY, and nothing is ever typed at a wake.

Undo restores only the fields an action wrote (`seenAt` and the shelving
fields), never `lastActiveAt` or `finishedAt`: a snoozed session keeps
working, and a whole-record restore would erase a finish written in between.

## Usage Limits Are Asked of the CLI, Never Guessed

Two questions, kept apart. *When did this session stop on a limit?* comes from
the session: a `turn-failed` hook with `limit` (Claude's `StopFailure`), or the
CLI's own notice on screen (`UsageLimitReporting.showsLimitNotice`, given the
raw screen text because notices are matched at a line's start); for a
conversation on the machine host, its thread (a turn that failed on a usage
limit, `threadStopped`, once per run, signal `thread`). *When does it
reset?* comes only from the harness's CLI (`UsageLimitReporting.read`: Claude's
`get_usage` control request, Codex's `account/rateLimits/read`), through
`HarnessLimitsCache`, keyed like capabilities. A notice limits nothing until
the CLI confirms a used-up window that binds the session, since the agent may
have printed those words itself. A thread's own reset time is never read:
the harness's CLI is asked, as for a hook. No session lends another its
reset.

One rule reads every CLI's windows (`shared/usageLimits.ts`). An answer the
mapper does not recognise throws, and a used-up window with no time leaves no
time, never a guessed one: waking a session into the same limit only stops it
again. `UsageLimitService` decides when to offer an automatic snooze (answer
in, terminal at rest, reset over a minute away, once per stop); the Snoozer
decides whether, and never replaces a time the person chose. A driver reports
limits by adding the `usageLimits` capability; the contract test
(`drivers/usageLimits.test.ts`) needs its fixtures under
`drivers/__fixtures__/usage-limits/<driverId>/`.

Every window draws main's one answer (`usageLimitsStore`, pushed whole). A
terminal session wears a strip above its terminal (`UsageLimitNotice`); a
conversation's composer wears conversation-ui's usage-limit strip, attached to
the top of its box (`components/Conversation/usageLimit.ts`,
`composerUsageLimitOf`): when it resets as the CLI said, how long until then,
and Snooze until reset (or, while snoozed until the reset, Wake now) through
the Snoozer, as the terminal's strip offers it. A snooze the person chose for
another time is theirs: the strip offers nothing over it. With no reset time
it offers nothing that waits for one.

A conversation's strip also offers **Resume at reset** (t3's, whose server
armed it on the thread and resumed by the thread's own reset time; Consola's
host composes no such worker, and reads no thread's time). The person's press
asks main (`usage-limits:resume-at-reset`, `UsageLimitService.resumeAtReset`),
which takes it only for a conversation main follows, stopped by its thread,
with a reset ahead the CLI gave, and keeps it on the stop
(`usage-limits.json`, `resumeAtReset`, shown back as Cancel auto-resume, t3's
words). When the known reset comes, main asks the CLI again, as for any
limit; once it no longer binds (or the CLI does not answer), the stop's run is
resumed through main's follower (`deps.resume`, then
`ConversationFollowers.resumeAfterLimit`, above), only while the follower
reads that very stop as the thread's latest and the conversation at rest: no
turn under way, no approval or question waiting. Not now (the conversation not open on the host, a side chat's turn
running, a question waiting), the limit stays, marked due, and main tries
again each time it reads the conversation (`conversationRead`); a resume due
over a day past its reset is let go (`MAX_OVERDUE_RESUME_MS`, as t3's
recovery lets one go). A later turn, a new stop, the conversation replaced or
the host's refusal ends it. Nothing types for a terminal session: its strip
offers no resume.

**A settled conversation is not resumed**, as t3's recovery resumes no settled
thread (`UsageLimitRecoveryWorker` skips one at every sweep, and its settle
disarms the resume). Settled is main's derived attention (`deps.settled`,
`attention.get(id) === 'settled'`: on the Settled shelf, by hand or by
auto-settle). Main asks it when the resume comes due, at the reset and at every
try after it, and a settled conversation's resume is let go there, not kept:
moving it back to the list afterwards starts nothing. While it is settled the
strip offers no resume (`composerUsageLimitOf`), and main refuses one asked
anyway ("Move it back to the list to resume at the reset", as t3's server
refuses it).
