# The side panel and the info panel

The tabs beside a session, and the glance panel between them and the conversation.

## The Side Panel Holds Tabs

Beside each session's conversation sits its side panel: one group of tabs,
or two, stacked or side by side. It is not the Automations overlay's own
side panel (`components/Automations/SidePanel.tsx`,
`.automations-side-panel`). Each tab is a tab of a kind (Changes, Files,
Terminal, Browser, Pull request, Side chats) or the "+" list's placeholder
(`NEW_TAB`). It is view state, kept in the renderer, never on a `Workspace`
or `Session` record.

- **Each session has its own side panel.** `sidePanelStore` keeps one
  layout per session (`layouts`, read with `layoutOf`): whether it shows,
  its tabs and groups, which tab is in front, what is maximized. Hiding,
  opening, closing, splitting or maximizing in one session leaves every
  other session's panel as it was. Every action that reads or changes a
  layout takes the session's id first, and the caller names the session it
  acts for. The store has no "current session": a caller that awaits (a
  side chat started from the composer, a page opened from the palette)
  still opens the tab in the session it was started from, even if the
  person has moved to another meanwhile. A session nothing was arranged in
  reads one frozen default (hidden, one empty group), the same object every
  time, so selectors over it stay stable. What stays shared by the whole
  window: the use counts, the header's shortcuts, the remember setting,
  whether the info panel shows, and all saved sizes.
- **`sidePanel/tabKinds.ts` is the only list of kinds** (`TAB_KINDS`), and its
  order is canonical: the header's shortcuts, the "+" list and the palette
  iterate it, and a stored layout is repaired against it, so none of them
  lists kinds by id; code that means one kind (a chord, the palette's commit
  rows, a terminal link) names it. A kind is an entry there, its view in
  `TAB_VIEWS` (`components/SidePanel/tabViews.tsx`, a component per kind,
  keyed by every id, so a kind without a view does not typecheck) and, if it
  has one, its mark in `TAB_MARKS`. Whether a kind applies to the session is
  its own `availability`, read from `TabFacts`, whose `checkoutPath` is
  `checkoutPathForSession`'s: Changes, Files and Terminal are unavailable
  while the worktree is removed, and say why in their tab.
- **A kind holds one tab or many** (`TabKind.tabs`). A one-tab kind's tab
  is named by the kind's id (`files`). A numbered kind (Terminal, so far)
  holds any number, each `<kind>:<n>` (`sidePanel/tabIds.ts`), titled by its
  number after the first (Terminal, Terminal 2), and a new one takes the
  lowest number its session's layout does not use. Code reads a tab's kind
  with `tabKindOf` and its title with `titleOfTab`. A one-tab kind's tab is
  named by its kind's id, so asking for it by that id is right
  (`isInFront(layout, 'pull-request')`); a numbered kind's tab never is, so
  nothing compares one to its kind's id. Browser and Side chats hold one
  tab each until they become kinds of many tabs of their own; that is a new
  value of `tabs`, not a new place to look. Use counts, the header's
  shortcuts and `TAB_MARKS` stay per kind: a second terminal counts as
  Terminal. Opening a numbered kind
  (`openKind`: its chord, header button, palette row) fronts the tab of it
  the person last used (`lastTabOf`: last brought in front, or last given
  the keyboard, `noteUsed`), else makes one; its chord hides the side panel
  while any tab of the kind is in front on screen (`isKindInFront`).
  `openNewTab` (Ctrl+Shift+backtick for Terminal, from the window, a shell,
  the conversation's terminal or a page) always makes one, beside the last
  used, in its group; the "+" list's choice makes one where the "+" was.
- **Every arrangement change goes through `sidePanel/layout.ts`.** Its
  functions are pure and return their input when an action does not apply;
  the store wraps each function that changes the layout in an action of the
  same name, and components change the layout only through those; the
  queries are called directly. The layout is a tree, so allowing deeper
  splits is a change of rule, not of format: `canSplit` is the one place a
  change checks the two-group cap (`MAX_GROUPS`). A stored layout from
  another build goes through `repairLayout`, which applies the cap to what
  storage holds, drops what it cannot keep (an unknown kind, a tab twice, a
  malformed id, a third group) and never throws. `SidePanelLayout` is
  version 2, which names a numbered kind's tabs; version 1 is read too, its
  one `terminal` as `terminal:1`.
- **The conversation's panel stays the unconditional first child of
  `ContentView`'s `Group`**, with the same key and no wrapper that differs
  between layouts. Opening, closing, splitting, maximizing or dragging in the
  side panel then only resizes the conversation; a remount would reattach
  its terminal at a captured size (see "Terminals Outlive Their Views"). A
  conversation on the machine host is drawn in that panel in the terminal's
  place, by the same rule.
  Each group's panel is keyed by its group's id, so a group that survives a
  split or unsplit is not remounted either. Inside the side panel's box,
  the groups and their drag context are keyed by the session
  (`SidePanel`'s `SessionGroups`). Two sessions can have groups with the
  same ids but different tabs and splits, and a `Group` left mounted
  across a switch would carry one session's split into the other and save
  it. The box itself stays, so the new session's groups mount at once at
  its size. A drag still under way when the session changes (a
  notification can switch it) drops nowhere: its context is gone, and its
  handlers do nothing once their session is off screen.
- **A shell mounts only through `bodyFor`**: in front, in a visible group
  (`isInFront`, `visibleGroups`), and available. A kind with `mount: 'front'`
  renders nothing anywhere else, and Terminal is one, because its view
  attaching spawns its tab's shell and main rebuilds a removed worktree
  first: a tab behind another, in a group Maximize hides, in a hidden side
  panel or for a removed worktree starts nothing. Every terminal of a
  session attaches through the same `shell:attach`, which resolves the
  session, its folder and a removed worktree's rebuild in main, never from
  the renderer. Attaching makes the window the shell's owner, which alone
  types into it and gets its output, so `shell:attach` and `shell:restart`
  are taken only from a window that holds the session's workspace. A shell
  takes the keyboard only on the person's own request (`takeFocusRequest`).
  `openKind`, `openNewTab`, `pressShortcut`, `bringToFront` and
  `choosePlaceholder` set a request only when the tab was not in front in
  that session's panel before and is after; a launch, a session switch, a
  return from an overlay or a page an agent opened (`showKind`, "Agents Use
  Pages Without Taking Them") sets no request by itself, so keys meant for
  Claude never land in a shell. A request names its session
  and its tab, and only that tab's view in that session takes it: a shell in
  front in another session never takes the keyboard after a switch. The "+" list takes the
  keyboard by the same rule. Under the Inbox or Automations the side panel's chords do nothing,
  and the palette leaves out the side panel's rows, so the two agree; a row
  the person runs there (the browser's, as on main) is their own action.
- **Every close of a side panel tab goes through `closeSidePanelTabs`**
  (`components/SidePanel/closeTabs.ts`): the tab's ✕ and Delete, its menu's
  Close, Close group, a view's own close, the "+" list's Escape and ⌘W.
  Closing a terminal's tab ends its shell, and the tab goes once main has
  ended it: a close main could not finish (it could not read what runs, or
  the window does not hold the session) keeps the tab and its shell, a
  toast says why, and nothing tries again by itself. While "Ask before
  closing a terminal with running processes" is on (Settings › Sessions,
  `settingsStore.askBeforeClosingTerminal`, on by default), a terminal with
  something running besides its shell, in the foreground or the background,
  asks first (`CloseTerminalDialog`, drawn from `terminalCloseStore`); an
  idle one closes at once. A close that takes several busy terminals (Close
  group) asks once, listing them all, and closes only the tabs it took as
  it began: the side panel's chords do nothing while a close question is
  up, and a tab that joins the group anyway stays. Main reads what runs
  from the shell's process tree (`shellProcesses.ts`: every descendant of
  its pid, from `/bin/ps`, run by its path with an argument list) on
  `shell:processes`, and `shell:close` takes the commands the person was
  shown (`commandOf`; never pids, since a loop's `sleep 1` comes back under
  a new pid every second) and ends the shell only while nothing else runs
  in it; what ended since does not count. Otherwise it answers what runs
  now, the question comes once more, listing it, and that question's Close
  ends whatever runs (`null`): a close asks at most twice. Both are taken
  only from the shell's owner or a window that holds its session's
  workspace. "Don't ask again" counts only with Close, and from the next
  close: the one it is ticked in still ends only what the person was shown,
  and asks once more should something new have started. Cancel and Escape
  close nothing they asked about and give the keyboard back to where it
  was (the terminal, for ⌘W from it). Hiding the side panel, switching
  sessions, Maximize and dragging never come here: they only hide a
  terminal's view.
- **⌘W closes the nearest thing** (`closeTarget`, macOS only), front to
  back: the Inbox or Automations; with the keyboard in a page or the browser
  panel's controls, the web page tab showing ("Pages Live in One Place");
  with the keyboard in the Files tab and a preview open, the preview; with
  the session's side panel open, the front tab of the group the keyboard is
  in, else of the group last pressed in (`pressedGroup.ts`, kept for the
  run and never stored), else of the first group on screen; otherwise
  nothing. While a modal dialog is open (Settings, the palette, a
  confirmation, a terminal's close question), it closes nothing behind it
  but the Inbox or Automations (`closeTarget`'s `modalOpen`), a page's
  forwarded ⌘W included.
- **The side panel's own closes, and the chords that hide it, never drop
  the keyboard to the body** (`keyboardAfterClose.ts`). The palette's
  "Hide side panel" row is not one of them: run with the keyboard in a
  shell or a page, it leaves the keyboard on the body, and that is
  accepted. A close from the tab bar or by ⌘W, with the keyboard
  on the tab or in what it shows, hands it to the tab now in front, else to
  the conversation (`keyboardAfterClose`), once the close is done. A tab closed from inside its own view
  (Changes' Escape, a view's own close button) or with the keyboard in its
  page, and a chord that hides the side panel with the keyboard in it or in
  a page, send it to the conversation's terminal (`keyboardToConversation`).
  Either way a held key's repeats stop at the window. An action taken from
  the conversation, the header or the palette leaves the keyboard where it
  is.
- **The Browser tab holds no page.** Pages stay in `BrowserHost` (see "Pages
  Live in One Place"); the Browser kind's view only claims the slot a page is
  drawn over, and only while mounted (`mount: 'front'`), so a tab behind, a
  hidden group or a hidden side panel never leaves a page drawn over the
  window. Its mark (an agent used the session's browser while no Browser tab
  showed it) is on its header shortcut while Browser is one of the three, on
  its tab while that is in a group on screen, and otherwise on the side panel
  toggle (`markPlaces`). `.side-panel-tab` is one of `BrowserHost`'s drag
  handles, so a tab dragged across a shown page does not stall. The drop
  target and the tab menu draw above the page's layer (`--z-browser-page`).
- **Layouts, use counts and the setting live in `sidePanelStore`**, on
  localStorage, never in `Preferences` (`sidePanel/sidePanelStorage.ts` is
  the only code that touches those keys). Each session's layout has a key of
  its own (`consola-side-panel-layout:<session id>`). One key per session,
  not one map of all of them, because every window shares localStorage and
  each window shows another workspace's sessions. For the same reason a
  window writes a session's layout only for a session of the workspace it
  shows (`writeLayoutsOnlyFor`, given `sessionShownHere` by
  `hydrateWorkspaceStore`): when that session's layout changes, and when
  remembering is turned on, by this window or another, which writes the
  layouts of the sessions it shows and never every layout it holds. A copy
  of another window's session, perhaps one read at launch, written from
  here would change that window's panel with nothing done there. A layout
  is written at version 2 (`SidePanelLayout`), under the same key. The
  window's own preferences (uses, the setting, the info panel) stay under
  `consola-side-panel`, and the last window to write them wins. A window
  follows other windows' writes of layouts and of the setting (a `storage`
  listener, `followStorage`) without writing them back, so a workspace that
  moves to another window keeps its sessions' panels. Layouts are written
  and read only while "Remember the side panel's layout" is on; turning it
  off removes every stored layout and keeps what is on screen, and every
  session then starts as one hidden group at the next launch. A
  session's layout goes with the session (`forgetSessionLocally`), and at
  launch, once main's first snapshot is in, stored layouts of sessions in no
  workspace are dropped (`keepOnlySessionsOf`); never from the empty list the
  store holds before that snapshot. The one layout for every session that
  earlier builds stored is not read: each session starts hidden once. The
  header's three shortcuts are the most used kinds, ranked once per run
  (`shortcutKinds`), so nothing moves under the pointer. Sizes live apart,
  in `useDefaultLayout`'s keys (the session pane, each orientation's groups,
  the Files tab), and are always remembered, whatever the setting. A
  `Group` inside the side panel mounts only once its box is laid out at its
  size (`useSized`): react-resizable-panels checks the saved sizes against
  the box as the group mounts, and one that mounts as the side panel comes
  on screen, before it is laid out, loses them and writes the loss back.

## The Info Panel States Facts

Between the conversation and the side panel sits the info panel
(`components/InfoPanel/`, `<Panel id="info-panel">`): where the session
runs, its branch and its pull request, said at a glance. Like the side
panel it is view state, kept in the renderer.

- **It is a glance.** Six sections in a fixed order (`INFO_SECTION_IDS`),
  where a later section joins: Environment, Branch, Pull request, Lineage,
  Background, Side chats. Lineage, the conversation's subagents (t3's word
  for who started whom), is there only while the session's conversation has
  any: a row each,
  which opens it in the conversation's place, or, inside one, its parent first,
  which goes back. It reads what the window holds (`useHeldSubagents`), and asks
  the host nothing. Side chats is there only while the conversation has any
  too: a row each, oldest first, named as the Side chats tab names its tabs
  (`sideChatLabels`), which chooses that side chat and opens the tab on it. It
  reads the list the held conversation already follows (`useHeldSideChats`),
  and asks the host nothing. A row with more behind it opens a tab
  (`openKind`, or `reveal` for a place inside the tab's view, such as the
  pane's merge card, which the view acts on once per `revealRequest.seq`);
  the Folder row copies its path, and its card, on hover or focus, explains
  the checkout (its branch, the session's folder (the path the row copies)
  and a worktree's main checkout). Under it, "Open in" opens that folder in
  the app last picked (`settingsStore.openInFavourite`, else the file
  manager, Finder on a Mac), as ⌘O
  (Ctrl+Alt+O elsewhere: a bare Ctrl+O is the terminal's) does from
  anywhere in a session pane; its chevron lists the apps main found
  (`main/openIn/`, one table), and a pick there or in the palette becomes
  the favourite. Main opens only an app it found, on the real path an
  absolute one leads to (links and `..` followed), which must be a folder
  and not an app's bundle, with argument lists; a test run records instead
  of opening. No folder (a removed worktree), no button. Nothing in
  the panel navigates or takes the keyboard, on mount or otherwise.
  Visibility rides with the layout (`sidePanelStore.infoVisible`,
  written only under the remember setting, shown when absent); folds sit in
  `settingsStore.infoSectionOpen` and are always kept. While the side panel
  is open on a session pane narrower than `INFO_PANEL_ROOM_PX` (1026px: 60
  columns of conversation beside both panels and their two separators,
  `PANEL_SEPARATOR_PX`), the panel steps aside
  (`infoPanelShown`, `infoPanel/stepAside.ts`) without writing `infoVisible`,
  everything that asks whether it shows reads that answer, and its toggle
  shows it anyway until the side panel hides or the pane has room. That
  keep is per session (`infoPanelRoomStore.keptIn`, in memory only), like
  the side panel it sits beside: each keep ends when its own session's side
  panel hides, so hiding another session's side panel, or switching to a
  session whose side panel is hidden, leaves it as it was. The pane is one,
  so it growing past the room ends every keep; and whether the person wants
  the panel is one setting, so hiding it, from any session, ends every keep
  too. A keep goes with its session. While all
  three show on a pane with that room, the conversation's `minSize` is those
  60 columns (`CONVERSATION_ROOM_PX`, `conversationKeepsRoom`), else 20%: the
  panels give way before it, and a split saved while the person kept the
  panel on a narrow pane never restores it narrower on a pane that holds
  them. That leans on react-resizable-panels, which re-registers a Panel
  whose `minSize` changes and re-validates its remembered layout, and a saved
  one as it restores. A folded section
  renders neither its rows nor its heading's actions (`InfoSection`), so
  whatever they read never starts. Showing, hiding or resizing the panel
  only resizes the conversation, which stays `ContentView`'s first child.
- **Background is what the agent left running**, for a conversation on the
  machine host alone, and only while there is something. The section's id
  stays `running`. Its commands come with the thread the window follows anyway
  (`runningCommandsOf`, `@consola/conversation/runningCommands`, the one rule,
  which the host checks a stop by and ties servers to commands with), and the
  desktop's view lists some of them (`listedCommands`, applied in
  `conversationRunning.ts`): the ones left running, monitors among them, and
  one a turn still waits on only while it runs a server the section lists, so
  that server stays drawn under it; never subagents. Any other command a turn
  waits on is the chat's to show, however long it runs: it joins once its turn
  ends with it still running, as the thread then says, with no timer, and
  leaves when it ends. Its servers are the host's to find: a held
  conversation follows them (`conversationRunning.ts`) while the section is open
  and the window on screen. Folded, it looks once as it appears and then every
  30 s, so a section with only servers can still be opened. A server one of the
  listed commands runs is drawn under that command, with no Stop of its own:
  the command's Stop ends both, and the agent is told. Any other server has a row
  of its own (`runningGroups`). The heading counts commands and those rows. A
  command's row opens in place on the whole command and what it prints (a
  subagent's on the command alone, since the host serves no thread of its); a
  server's opens it in the Browser tab, or with ⌘ in the person's own browser.
  Stop shows on hover and keyboard focus: a command's only once the agent no
  longer waits on it, where its harness can stop one alone
  (`supportsBackgroundStop`: Claude and Codex), and a server's where the host
  says it can end alone (`canStop`). A refusal is said in the row. A command
  keeps one row from waited on to left running. A row that leaves with the
  keyboard on it hands that to the conversation.
  Attention reads none of this: a dev server left running still reads as
  finished. `running.spec.ts` runs it in the real app.
- **One budget per pull request.** `workItemDetailsStore` is the only way to
  an item's details. The Inbox's pane, the Pull request tab and the info
  panel share its entries (`detailsKey`: workspace, account, item). It reads
  only for an active viewer (`watch`, through `useWorkItemDetails`), one
  read per item at a time, at most once per `INBOX_REFRESH_INTERVAL_MS`
  (a failed read counts as one, quiet or loud) unless forced by the person's
  Refresh or Retry or the re-read after a write. A forced load never takes
  the answer of a read already in flight, which may predate the write,
  unless a loud forced load started that read; it waits, then gets one more.
  The store's own reads (a watch's first load, the re-check once an entry
  goes stale) are quiet once the entry holds details, so the pane's editors
  never lock under the person's typing. The mergeability poll is its own: a
  few quiet reads while `mergeState` is `UNKNOWN`, only while watched
  (`MERGE_STATE_POLLS`). At most `MAX_UNWATCHED_DETAILS` (20) entries nobody
  watches keep their details, the least recently read dropped first. A
  folded section, a hidden panel, a tab behind another and the mark read
  nothing: `useDetailsEntry` reads the cache and never watches.
- **A branch's pull request is found in main** (`BranchPullRequestFinder`),
  for a session linked to none. Main reads the branch from the folder
  (`readBranchIdentity`), so the renderer never sends one; origin is mapped
  by the driver's `repoOfRemote`, and `lookupPullRequests` is asked once per
  provider, account, repo and the branch's name on the remote per interval
  (`BRANCH_LOOKUP_TTL_MS`, counted from the ask, not the answer, less a
  few seconds' slack, `ASK_SLACK_MS`, so the renderer's re-ask one interval
  on is not served the old answer), a failure kept as long as an answer,
  sooner only for Retry or Refresh. It is asked
  only while someone looks: the info panel shown with Pull request open, or
  the Pull request tab in front
  (`useBranchPullRequestLookup`, from `ContentView`). It is never written to
  the record; Link writes `workItem`. Every answer names the branch it was
  read for and counts only while the checkout is on it
  (`foundPullRequestOf`). `branchPullRequestStore` never lets an answer that
  says nothing new replace one that does: an answer for another branch
  never ends a lookup (one more is asked), a failed lookup keeps a pull
  request already found for the same branch, and an answer that read no
  branch keeps the asked branch's answer, or fails it so Retry is offered.
- **Branch facts never fetch**, on git 2.44 and later (`readBranchFacts`,
  through `readGit`: `GIT_NO_LAZY_FETCH=1`, which an older git ignores, so a
  partial clone's diff there fetches what it lacks; `GIT_TERMINAL_PROMPT=0`,
  a 10 s timeout and argument lists): every count is against what the clone
  already has, and what git cannot answer is a line not drawn, never a throw.
  "vs" compares with the session's pull request's base when its details are
  cached, else `origin/HEAD`, never a guessed `main`. They are read while the
  Branch section is open and again after each git status refresh of that
  checkout (`gitStatusStore.refreshedAt`);
  a load during a read gets one more read after it (`branchFactsStore`), so
  a commit made mid-read is counted. Uncommitted, like the header's counts,
  reads the stats git gave for its own checkout (`statsFor`, `statsRoot`),
  never the last checkout's during a session switch, and says `None` only
  when git did (`uncommittedFor`): while git reads its checkout for the
  first time the row stays with no value, so the rows below do not jump;
  with no read of it under way and none landed (a folder below its
  repository's top, whose status is never read), or where git said no
  repository, the row is not drawn.
- **A kind's mark has a tone** (`agent` or `alert`), and every mark takes
  the same three places (`markPlaces`): its header shortcut; its tab in a
  group on screen, drawn there only while behind another tab, since in
  front its view says it; and with neither, the side panel toggle.
  `markDots` is where a tone becomes `data-agent-dot` or
  `data-alert-dot`. The toggle draws every mark left to it
  (`marksOnToggle`), the red dot in the corner and the accent one 8px to its
  left, and says each after its label, in registry order
  (`labelWithMarks`). The Pull request mark (a failing check, changes
  requested) reads the newer of the cached details and the Inbox snapshot's
  item (`pullRequestAlert`), and never asks for a read.
