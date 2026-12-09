# Sessions, checkouts and worktrees

Where a workspace was left, how a session is named, which checkout its git views read, and when its worktree goes.

## Each Workspace Remembers Where It Was Left

Switching workspaces returns to the view that workspace was last on, rather
than the blank composer. A "view" is the pair `(activeSessionId, overlay)`
— exactly what `MainContent` routes on. Both travel together because opening
the Inbox or Automations does not clear the session: either overlays the pane
while the session keeps running behind it, so remembering one without the
other loses half the answer.

`ViewMemoryService` (`state/ViewMemoryService.ts`) owns this, keyed by
workspace and persisted to `view-memory.json`. Keyed by workspace rather than
by window because a workspace outlives the window showing it, and main already
guarantees at most one window holds a workspace — so an entry has one writer.

Three things are load-bearing:

- **Not a field on the `Workspace` record.** Every `WorkspaceService` write is a
  synchronous fsync of the whole list plus a full snapshot pushed to every
  window. That is right for renaming a workspace and absurd for clicking a
  session, which is why navigation has its own small file that nobody
  subscribes to.
- **Resolution happens on read**, in `resolveRememberedView` — a dangling
  session id becomes `null`, while workspace destinations remain available.
  Because every read goes through it, nothing upstream
  has to eagerly clean up after a delete. A dangling id never resolves to a
  *substitute* session: mounting one spawns a PTY the user never asked for.
- **"No session" is a remembered state**, not an absence of one. Backing out to
  the composer on purpose is written through, so returning does not resurrect
  the session. For the same reason, anything that means "start something new"
  — `openNewSessionComposer` — must not route through `setActiveWorkspace`,
  which restores the remembered view.

## Session Names

Only a session still called `NEW_SESSION_NAME` is named automatically: not one
with `nameIsUserSet`. Everything Consola names itself is
born with another name, so a name anyone chose is never a candidate.

Main's `SessionNamer` is the only automatic writer. It writes a stand-in from
the first message (`readFirstPrompt`), then a generated title, each by
compare-and-set through `updateSession`, so any rename in between wins. A
generated name never sets `nameIsUserSet`; only Regenerate replaces a typed
name. A name given inside the CLI is adopted as user-set (`readCliNameSince`),
but only a change after the first read counts: a fork's inherited title is a
baseline, never adopted, while a brand-new session still called "New Session"
starts with an empty baseline.

A conversation on the machine host has no transcript under its id: main's
follower reads its thread instead (`SessionNamer.conversationChanged`). The
stand-in comes from the thread's first message, then the title the host
generated for the thread on its own instance takes its place, by the same
compare-and-set, only over that stand-in and never while the workspace has
titles off; Consola makes no title call of its own for it.

The title call is one throwaway non-interactive call (`generateText`) from the
home directory, with no tools, no hooks and no persistence. It is never a
session, and nothing is typed into a terminal to obtain a name. While a
session's inline rename field is open its sidebar row stays where it is: a row
that changes list remounts and would lose the field (`renamingStore`, `pinHold`
in `renderer/sidebar/openRowHold.ts`).

## Git State Belongs to the Checkout

A session runs in its scope's folder or in its own linked worktree
(`Session.cwd`). Everything git-shaped — header stats, the review panel, the
explorer's colours, palette commits — reads `checkoutPathForSession`, never
the scope's path. A worktree has its own branch, index and changes, so the
scope would report (and commit) a different checkout than the agent edits.

The agent can also move itself: Claude's `EnterWorktree` moves the whole
process into a worktree Consola never made. While a session works, its
terminal asks the driver where the process is (`readWorkingDirectory`,
Claude's own `<config>/sessions/<pid>.json`), and main records a difference
as `Session.agentCwd` (`WorkspaceService.recordAgentCwd`, its only writer; a
harness switch only clears it, since the new process reports for itself).
`checkoutPathForSession` prefers it, so every git view follows the agent.
Launching never does: spawns still start in `cwd`, and the CLI reports again
from there.

A conversation on the machine host has no process to ask: main's follower
reads its thread's `worktreePath` (`ConversationFacts`), and
`ConversationAttention` hands each change to `recordAgentCwd`. So a
conversation's own worktree, made for its first message or moved into by the
handoff tool, is followed as an agent's move is, and its open stays in `cwd`.
The pane reads the worktree's checkout again whenever the thread's branch
changes: the host renames a new worktree's branch after binding it, and no
window's focus would read it again.

Whether a folder *is* a worktree is asked of git (`readCheckout`, cached per
folder in `checkoutStore`), not inferred from the record: a scope can itself
be a worktree. The info panel's Folder row and the sidebar's worktree line read
that one answer, so they cannot name different branches for one session.

## Worktrees Are Removed, Sessions Stay

Consola removes its own worktrees (direct children of
`~/.consola/worktrees`, `isManagedPath`) when their work is done, by rules
the person turns on: a finished pull request, a session settled for N days,
an automation run that ended, or deleting the session. Every rule is off by
default, globally (`Preferences.worktreeCleanup`) and per workspace
(`Workspace.worktreeCleanup`: absent inherits, `off`, or `custom`). Agents
reach the same removal through `consola_cleanup_stale_sessions` and
`consola_delete_session` (`SessionCleanupService`), which keep their contract
and always delete the session.

- **One decision function.** `worktreeCleanup/policy.ts` `judge` decides
  every removal, for every caller — the sweep, Preview, the delete dialog,
  "Clean up now", the MCP tools — from facts `FactGatherer` reads. It does no
  IO, and any fact that is missing or unreadable keeps the worktree. Only
  `WorktreeExecutor` touches disk, and it judges again, from fresh facts,
  under the folder's lock first. Never `--force`: git's refusal of a dirty
  tree is the last guard. Main writes every sentence a verdict carries; the
  renderer shows them and never interprets a reason.
- **What keeps a worktree** is listed once, in `treeBlockers` and
  `userBlockers`: anything uncommitted, unpushed, hidden from `git status`
  (skip-worktree, assume-unchanged), ignored with no identical copy in the
  main checkout (rebuildable folders like `node_modules` excepted), a nested
  repository, a lock, a process still running in it (`lsof`; unreadable is
  unknown), an automation run whose checkout it is, working in it or parked
  at a gate or a retry with no process there (`heldCheckouts`), a session on
  it that is working, waiting, held by a run, open in a window or active
  within the hour, and any other session still using it through `cwd` or
  `agentCwd`.
- **The session stays.** For the sweep's rules the session keeps its
  record and `cwd`; the executor writes `Session.removedWorktree` on every
  session of the tree (`WorkspaceService.recordWorktreesRemoved`, its one
  writer with `clearWorktreeRemoved`) and a keep-ref,
  `refs/consola/worktrees/<folder>`, at HEAD in the clone — record before
  removal, so a crash leaves a record over a folder that still exists, which
  the rebuild reads as "exists". The keep-ref is what keeps the commit: a
  pull request's checkout can be detached, or its branch reset by a later
  checkout, and gc drops what nothing references. It goes after a rebuild,
  and when the last session naming the folder is deleted.
- **A rebuild uses the same path and the recorded commit**
  (`WorktreeRebuilder`, `WorktreeService.restore`), with git hooks off. Never
  `ensureWorktree`, `refreshPullRequest` or the provider's checkout: those
  move to a pull request's latest head, and Claude trusts a folder per path,
  so a full-tools session rebuilt onto commits it never saw would load their
  hooks and settings with no trust prompt. Every spawn of a recorded session
  rebuilds first (`TERMINAL_CREATE`, `TERMINAL_RESTART`, the shells,
  `SessionLauncher.resolveFolder`), and the pane says so (`launchNotice`).
  `checkoutPathForSession` answers `undefined` while a worktree is removed.
- **Only the rebuilder recreates a folder a record names.** `ensureWorktree`
  hands such a path to it (`restoreRemoved`) before anything else, so an
  Inbox click or an automation run lands on the recorded commit rather than
  recreating the folder at the latest head under an already-trusted path.
- **One lock per folder** (`PathLock`, keyed by real path): removal, rebuild,
  `ensureWorktree`, `refreshPullRequest` and a new session's checkout all take
  it — a per-item chain outside, the path lock inside. A folder just handed
  out counts as in use for ten minutes (`recentlyPrepared`), covering the gap
  before the session that will use it is recorded.
- **Branches.** A rule that keeps the session keeps the branch, so the
  session can be rebuilt. Deleting a session deletes only a `consola/*`
  branch or one whose pull request is finished, compare-and-swap at the
  commit that was checked.
- **A delete judges where the session works**: its `cwd` and its `agentCwd`.
  When that is its own managed worktree and the guards would let it go, the
  confirmation offers "Also remove its worktree"
  (`SessionDeletePreview.choice`), checked when "You delete the session"
  would remove it. The person's answer overrides that rule either way, never
  a guard. A conversation's delete waits for the host to close it
  (`CONVERSATION_CLOSE_WAIT_MS` at most), judges with the host's processes
  excused, then waits for its CLI to leave the folder.
- **A removal a delete wanted is tried again** when only something passing
  kept it (its session busy or held, a process in it, the host still closing
  its conversation: `RemovalsWanted.passes`). Main records the folder
  (`worktree-removals-wanted.json`) and sweeps again soon (`REMOVAL_RETRY_MS`)
  and at every sweep, every guard applying each time. It is forgotten once
  the folder is gone, a session or a live thread names it again, or work in
  it keeps it, which is the person's to settle. An unticked box records
  nothing.
- **The host's threads count.** Main and the machine host share no lock, so
  right before removing, the executor asks the host (`GET
  /machine/worktrees`, `hostClaim`) whether a live thread works in the tree
  before main recorded it, or the host is preparing it; either keeps it. A
  conversation's delete keeps the tree when the host does not answer; a
  terminal session's delete and the sweep go ahead.
- **Orphans are the person's.** A managed folder no session names (its
  `cwd`, `agentCwd` or a recorded removal) is an older leftover or a worktree
  kept on purpose, so no sweep and no rule removes it, and turning a rule on
  never does (`removesMore`). Only Clean up now does, after asking with each
  folder named, and only those the person confirmed (`run`'s `orphans`),
  each judged as a deleted session's tree (`orphans.ts`). No answer from the
  host means there are none (a listing over 4 MiB counts as none); a live
  thread naming one, the host preparing it, or a change within the hour keeps
  it, asked of the host again under its lock right before it goes
  (`leftoverClaim`).
- **An open conversation keeps its tree from the sweep** (`open-on-host`),
  not from a delete: removing the folder would fail its next turn, or a
  window holding it would rebuild it at once. A host restart does not end
  it: one open when the host ended counts until its window opens it again,
  it is closed, or its record goes. Consola's restart clears it before the
  conversation is shown again.

A run's own checkout is a tree too, recognised by its run record or its git
folder's `consola.run`, removed with its git folder by `removeRunClone`
(never `git worktree remove`) after its branch is fetched into the person's
clone as a keep-ref, recorded on its sessions and its run, and rebuilt from
it; never while its run is open. Unlike a linked worktree's, its keep-ref
stays after a rebuild, for as long as the folder exists: a shared clone's own
refs keep nothing in the person's clone, so without it a `gc` there would
drop the rebuilt checkout's commits. Its rules are its run's: an ended run
(`run-finished`), and, off by default, *Remove a run's own checkout once its
run is no longer in history* (`runForgotten`); Retry, or opening a step's
session, rebuilds it. Its keep-ref goes only once no session and no run in
history names the folder and the folder is gone (`releaseRemovedWorktreeWith`;
`git for-each-ref refs/consola/worktrees` lists them), and its
`.consola-cache` is regenerable, never a reason to keep it.
