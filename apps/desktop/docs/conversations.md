# Conversations on the machine host

A session whose conversation runs on the machine host instead of a terminal: how main opens, relays, follows and guards it.

## Conversations Run on the Machine Host

A session's conversation can run on the machine host (`@consola/host`'s
`consola-machine-host`, many sessions in one process) rather than in a
terminal, and every new session a window asks for does,
where it can. Main starts the host as Consola starts and stops it at quit
(`main/machineHost/`); the renderer reaches a session's conversation only
through a `MessagePort` main relays to the host's Unix socket. Reaching that
socket is running any binary as the person, so:

- **Main decides which sessions are conversations.** A session a window asks
  for (`WORKSPACE_SESSION_CREATE`) is made one (`Session.onMachineHost`) when
  it is interactive, has no tool policy, runs on a harness the host runs
  (`MACHINE_DRIVERS`: Claude and Codex) and the app has a host to run it on
  (`startsAsConversation`: packaged, staged in development, or the one a
  test run names; a test run that names none keeps every new session a
  terminal) that is not failing to start (`MachineHostProcess.failing`: its
  last start ended before it was ready, or main gave up on it), so the person
  can always make a session that works. A window's own `onMachineHost` is
  dropped. The field is fixed
  for the session's life (absent from `allowedSessionUpdates`); sessions main
  launches itself (work items, `consola_start_session`, conductors, steps)
  stay terminals: each delivers its first prompt by typing it into a
  terminal, and moving them is a change of its own. Only such a session is
  opened on the host.
- **A conversation never gets a terminal.** `TerminalManager.refuseLaunch`
  refuses one for it, from a pane (`TERMINAL_CREATE`) or from main
  (`startHeadless`), `WorkspaceService.updateSession` never marks it
  `hasStarted` (which would make it a terminal session), and a harness switch
  or a launcher's prompt into it (`SessionLauncher`) is refused in words.
  The pane draws it in the terminal's place (`ContentView`'s first panel, by
  the same rule) and never sets `hasStarted`.
- **What needs a terminal is not offered to a conversation**: its
  menus have no Switch harness (`offersHarnessSwitch`), no Regenerate title
  (`canRegenerateTitle`) and no work item action run in it (`RunActionMenu`),
  main's refusals stay behind them for a window that asks anyway, and the
  sidebar never asks a driver for its model (`useSessionModel`): it shows the
  model it was opened on. Text Consola hands a session for the person to
  finish (a Fix, a code selection's reference, a page's screenshot) goes into
  a conversation's composer draft, never sent (`pasteIntoSession`,
  `pasteIntoComposerDraft`), where a terminal session's CLI gets it typed;
  while a message from the box is on its way it waits apart, and joins the
  box once the host has answered (`messageOnItsWay`). These read
  `onMachineHost`, never a driver id.

- **The renderer names a session, nothing else.** `conversation:open-port`
  takes a session id and a request id. Main finds the session in its own
  records, checks the asking window holds its workspace, and builds the open
  itself (`ConversationService`): the harness record whole
  (`machineHarnessRecord`), the folder it launches in (`sessionFolder`, never
  `agentCwd`), its model, and the person's folder answer. No binary, folder,
  harness record or instance from the renderer reaches the host. A session
  with a tool policy, a conductor and a harness the host does not run are
  refused in words. Every await of an open (a worktree's rebuild, the host
  starting, the open itself) is a window in which the record moves on, so
  each check after one runs the refusal again and holds the record to the
  conversation and harness the open was built for: a session that changed
  closes on the host what was opened for it.
- **A port reaches one session.** Each port is one end of a
  `MessageChannelMain` whose other end main joins to the host's socket for
  that session alone (`GET /ws?session=<id>`, `relay.ts`), frame for frame,
  unchanged. Over it the host serves the session's own thread, its side chats,
  and its subagents' threads, the last read-only: each is asked of the host's
  record every time, and no command, upload or app request reaches a subagent's
  (`packages/host/AGENTS.md`, "The handle"). Main's cap is the memory guard: a frame over
  `SOCKET_FRAME_MAX_BYTES` either way closes the relay (the renderer copies a
  message before it can measure it). Either end closing closes the other; the
  session runs on until its record goes (`prune`, which also closes a
  conversation a harness switch or a fresh start replaced) or Consola quits.
  A window that closes or changes workspace loses its ports.
- **The port comes from main and nowhere else.** Electron's bridge cannot
  pass a port, so main posts it to the asking main frame
  (`senderFrame.postMessage`), and the preload hands it on with
  `window.postMessage`. `conversationBridge` takes only a message whose
  `source` is the window itself, of the preload's type and its own ask's id:
  an MCP app's frame posts to the same window. A port that comes after its
  ask was given up is closed.
- **Folder trust.** An open in a folder its CLI does not
  trust, with no answer, comes back as the host's question, which the window
  puts to the person (`conversation:answer-folder`). Main keeps the answer
  in `folder-answers.json` by the folder's real path, never in a CLI's file,
  and sends it with every open there. A no closes every session main has open
  in that folder that loads its settings (`harness-<id>`), since the host
  judges an answer only as a session opens. A refusal without a question is
  final.
- **The access mode is the person's.** A new conversation's thread opens in
  the access mode the person last chose in a conversation's permissions
  switcher (`Preferences.conversationRuntimeMode`, kept by main in
  `preferences.json` and sent with every open, `approval-required` until they
  make one); the host makes it one the harness offers (the nearest below it,
  else `approval-required`), and a thread it already holds keeps its own. Only
  the person's switcher changes a running thread's mode: the pane runs
  `set-runtime-mode` through the conversation, which only the machine host
  takes and applies from the next message (it refuses the change while a turn
  runs on a harness whose session the change restarts, Claude's), and once the
  host took it the pane has main keep it
  (`preferences:set-conversation-runtime-mode`). `packages/host/AGENTS.md`,
  "The host never moves a thread's access mode". A cloud session's chat shows
  its mode, said, not offered.
- **Terminal sessions stay terminals.** Only a session main made a
  conversation (`onMachineHost`) is opened on the host. Every other, each one
  made before conversations moved to the host included, is a terminal session until it is closed, and so
  is one that has run in a terminal (`hasStarted`) or has one running now: its
  conversation is the CLI's transcript.
- **The host's process.** `process.execPath` with `ELECTRON_RUN_AS_NODE=1`,
  over the login environment, from the packaged app's
  `Resources/machine-host/` or, in development, `dev-resources/machine-host/`
  (`pnpm run dev` stages it with `stage:machine-host`, and goes on without it
  when staging fails; rerun that after changing the host). The host takes
  `ELECTRON_RUN_AS_NODE` out of its own environment before it runs anything,
  or every CLI and agent command would inherit it and an Electron app among
  them would run as plain Node. Its state folder is `<userData>/machine-host`,
  one host per profile, which it locks and makes private itself; its socket
  is in a short folder of its own under the user's temporary folder
  (`machineHostFolders`), since a Unix socket's path holds 103 bytes. It gets
  `--end-with-stdin` and a pipe main never writes, so a Consola that crashed
  leaves no host holding the lock. One that ends unasked is started again
  after a growing pause, and each window's client asks for a new port and
  follows its thread on from its last sequence; one that ends before its
  ready line five times in a row is let be until Consola starts again, and
  `MachineHostProcess.problem` says why, in the host's own words from its
  log; a conversation's open is then refused in those words, with Try again,
  rather than tried again for good. The log (`machine-host.log`) is the installed app's in
  `~/Library/Logs/Consola/`, a development or test run's in its profile's
  `logs/`, and moves to `machine-host.old.log` past 5 MiB. A test run starts
  only the program `CONSOLA_TEST_MACHINE_HOST` names.
- **`@consola/runner-protocol` loads only for conversations.** It is ESM,
  which main's CommonJS loads with `require` (from inside `app.asar` once
  packaged), so main never imports a value of it as its modules load:
  `loadRunnerProtocol` loads it once, warmed by `setupConversations`, and a
  failure stops only conversations, in words.
- **The pane** (`components/Conversation/`, loaded only when a conversation is
  shown, `React.lazy`, so a window of terminals never loads its client, and
  the website's demo draws it over recorded threads, with no client: "Electron
  IPC Bridge Pattern") draws it with `@consola/conversation-ui`'s timeline and
  composer, inside the renderer's Radix `<Theme>`, from the client
  `services/sessionConversation.ts` holds (`@consola/conversation-client`'s
  `MessagePortConnection` over `conversationBridge.openPort`, a target that
  is the session's thread on the host, its `claudeSessionId`, and `local`).
  Images load from no origin (`CONVERSATION_IMAGE_ORIGINS`, and the page's
  `img-src`, which adds only `blob:` for the pictures the person attached, a
  step's images read from the host, and the images the window reads);
  attachments are on (the host stores uploads), and a sent message's images are
  drawn from the bytes the window reads back over the same port
  (`attachments.read`, kept by `services/attachmentImages.ts`); an MCP
  app is drawn in its tool's place, from the document main serves (below).
  Mounting it takes the keyboard into the composer, as a terminal's pane
  does; `keyboardToConversation` finds it there too.
- **A picture an answer embeds by its path is main's to read**
  (`conversation:read-image`, `machineHost/localImages.ts`): only for a
  conversation of the window's workspace, only a regular file that is a
  PNG, JPEG, GIF or WebP by its bytes, of at most 20 MiB and 40 million pixels
  as its header says, and only in the home folder, the temporary folders or
  the session's own, a few at a time. The path is walked a part at a time
  (`walkInside`), and no part, a link's target or a `..` included, is looked at
  before it is known to be in one of those folders or on the way to one, so no
  path reaches a server through a network mount. The view draws it from a
  `blob:` URL (`loadLocalImage`), so `img-src` is unchanged.
- **An agent's steps are a work log** (`conversation-ui`'s "The work log"),
  which the pane and the Side chats tab fill the same way:
  - What an opened row shows is read over the conversation's own port
    (`SessionConversationView.itemSource`, `conversation-client`'s
    `makeItemSource`), by the row's thread and item, so a side chat's rows read
    through it too. A command's output is followed as it runs only once the
    host's config says it streams one (`commandOutputStreaming`). Letting the
    conversation go ends every read and follow, and refuses the next
    (`CLOSED_WORDS`). `machineConversation.test.ts` runs it on the real host.
  - Paths are shortened against the session's checkout (`useSessionFolder`,
    from the tab facts, so `checkoutPathForSession`), never the scope's path.
  - An edit's row offers Open in Changes while that tab applies to the session
    (`openFileInChanges`). The path is the agent's text, so it is only compared:
    it must be inside the checkout, and git, asked at the press, must list it as
    changed. Then the Changes tab opens on that file, whose header is held at the
    top of the list while the diffs load, until the person moves the list
    (`GitReviewDiffList`, for every asker). For any other path a toast says why
    and nothing opens. It takes no keyboard; a press in a side chat the
    Changes tab then covers hands the keyboard to that tab.
  - Settings › Appearance › Tool steps in conversations
    (`settingsStore.toolCallVisibility`, Show all by default) says which steps
    are listed, in every open conversation at once.
- **An MCP app's document is main's to serve.** It is
  untrusted HTML, which the machine host saved for the session's thread
  (`userdata/attachments` in its state folder, shared by every session), and
  the host serves no page (its one port is Consola's MCP server, below). So
  the pane hands the timeline an app host
  (`ConversationPane`'s `appHostOf`) whose `documentUrl` asks main for an
  address each time an app's frame opens (`conversation:app-document-address`,
  by the session and the attachment id its tool row names, never a path),
  whose commands run through the conversation (`runAppCommand`,
  `mcpAppCommand`), and whose `pageOrigin` is the page's. Main
  (`machineHost/appDocuments.ts`) gives an address only to a window that
  holds the session's workspace and has its conversation open (a port main
  relays to it, `ConversationService.isOpenIn`), for a document the host has
  for that thread: `consola-app://<label>/<attachment id>?grant=<64 hex>`, on
  `MCP_APP_DOCUMENT_SCHEME`, a privileged standard and secure scheme
  registered in `index.ts` and handled on the windows' own session alone (the
  in-app browser's partitions do not handle it), one origin per session
  (`appDocumentLabel`, a hash of its id), and a grant of
  `APP_DOCUMENT_GRANT_MS` (a minute) for that session's document. The grant
  is a bearer token within its minute, checked for liveness on each load:
  Electron's handler cannot tell who loads an address, so whoever loads it
  in that minute gets the document, and every load checks the grant names
  its origin and path and that the window it was made for still has the
  session open, then asks the host again
  (`GET /machine/sessions/<host id>/app-documents/<attachment id>`, which
  answers only a document a tool row of that session's thread names and
  whose id is one the orchestration saved for that thread, never another
  thread's, an image or an upload, as
  `mcpAppDocumentResponse` answers it: the bootstraps, the frame's sandbox and
  the policy the tool declared). Main serves the body, that policy (refused
  unless it starts with the sandbox) and `APP_DOCUMENT_HEADERS`, nothing else:
  no `frame-ancestors` (the `file://` page cannot be named in one) and no
  CORS. The frame is `conversation-ui`'s, sandboxed without
  `allow-same-origin`, so every document runs at an opaque origin of its own
  (no cookie, storage or DOM of the page's or another document's, its own
  session's included), with no popup and no top navigation; the preload does
  not run in it, and `guardedIpc` refuses a subframe besides. The page's
  policy lets frames load `consola-app:` alone (`frame-src` in
  `renderer/index.html`), and that is what holds an app's frame to the
  scheme: Chromium checks the page's `frame-src` on every navigation of the
  child frame, one the frame starts itself (a link, its own `location`) and
  every redirect included, so a move anywhere else (`http(s)`, `data:`,
  `blob:`, a redirect off the scheme) fails with `ERR_BLOCKED_BY_CSP` before
  a request is made (seen on Electron 43). It is load-bearing: widening
  `frame-src` would let any app put any web page in its frame
  (`renderer/pagePolicy.test.ts` fails if it allows more, and
  `mcp-app.spec.ts` sees the page's policy refuse an app's link out, with no
  request made). A move it
  lets through, to another `consola-app:` address, is refused unless its
  grant was made for that address; main adds no navigation guard of its own.
  Either way the view stops an app that leaves its page and takes the frame
  away. Nothing in the
  renderer listens to the page's messages but `conversationBridge`, which
  checks `event.source`; any listener added must too, since an app can post
  to the window. A link an app asks to open (`ui/open-link`, http or https
  alone) asks the person nothing, as in t3's chat, and opens only from a
  click in the app, by two checks: the view hands it on only while the app's
  frame holds the page's focus (conversation-ui's `LINK_NEEDS_A_CLICK`), and
  `components/Conversation/appHost.ts`'s `openLink` opens it only while the
  page holds that click's transient activation
  (`navigator.userActivation.isActive`), throwing otherwise, so the app is
  refused with "Links open only from a click in the app.". One link per click
  is held by the activation and by a one-second pause after each open
  (`LINK_COOLDOWN_MS`, per conversation pane), in which every other link is
  refused in the same words whatever the activation says: Chromium does not
  always spend a click's activation at once when main refuses the window, so
  the activation alone let a second link through. It always opens in the
  person's default browser, whatever "Open links in" says, as t3's app links
  do: `window.open` with the address, which main's window-open handler
  refuses as a window and hands to `shell.openExternal`.
  `mcp-app.spec.ts` draws one in the real app over the host's MCP app
  replay, and opens its link.
- **A conversation's links follow Settings › Browser › "Open links in"**, as
  a terminal's do (`components/Conversation/conversationLinks.ts`, handed to
  every timeline the window draws a conversation with as `onOpenLink`: the
  pane's, a subagent's and the Side chats tab's). The choice is read at the
  click: under Consola, a plain click on a web link opens it in the session's
  Browser tab (`openKind`, `browserBridge.open`) and the anchor's own opening
  is stopped; otherwise, and for a click with ⌘, Ctrl, Shift or Alt
  (`linkTargetFor`), the anchor opens apart, to the default browser. A
  right-click on a web link, or the menu key or Shift+F10 on it, opens its
  menu (conversation-ui's `linkMenu`, handed beside `onOpenLink` as
  `conversationLinkMenu`), as t3's chat does, whatever "Open links in" says,
  since the person chose: "Open in integrated browser" opens it in the
  session's Browser tab (`openKind`, `browserBridge.open`, a failure logged),
  "Open in system browser" sends it to `window.open`, which main's
  window-open handler hands to `shell.openExternal`, and "Copy Link" copies
  the address as the link holds it.
- **Consola's own tools draw apps.** Every conversation's
  CLI gets Consola's MCP server, which the host serves (t3's `t3-code` name,
  `packages/host/AGENTS.md`, "Consola's MCP server and its apps"):
  `consola_show_changes` (the checkout's uncommitted changes, read with git
  in the session's folder, drawn as a diff) and `consola_write_artifact` (a
  handover or other document the agent writes, drawn in place). Each declares
  a `ui://` document with no domain in its policy, so it can reach nothing,
  shows what its tool returned as text (never markup), calls no tool, and
  still answers the model in text. The machine host serves it on a loopback
  port of its own, `/mcp` alone, to a provider session's bearer token, which
  reaches its CLI over stdin or the CLI's own API (Pi's in its environment),
  never a command line another account's `ps` would show; it refuses any
  request with an `Origin` or another `Host`, and caps each thread's requests
  in flight: a CLI reaches an MCP server over HTTP, never a Unix socket, so
  this is the one port it opens, and main does not see it. Only a server
  that serves t3's orchestration (an agent run's) gets t3's instructions
  naming its tools, in every harness. `consola-apps.spec.ts` draws both in the
  real app over the host's replay, with markup in what the tools returned
  shown as text and nothing run.
- **Side chats**: `/side` or `/btw` and a question in a
  conversation's composer forks its thread on the host into a side chat
  (`SessionConversation.startSideChat`, `conversation-client`'s
  `startSideChat`: in the thread's access mode, on the next message's model,
  on the session's instance and folder, so the folder answer holds), and
  brings the side panel's Side chats tab forward on it (`openKind`), the
  keyboard left in the composer. The tab
  (`components/Conversation/SideChatsPane.tsx`, loaded with the pane) is one
  kind for every side chat (a kind appears once): `conversation-ui`'s
  `SideChatView`, a tab per side chat as t3's right panel had, and the chosen
  one's timeline and composer, followed over the conversation's own port
  (`SessionConversation.sideChat`), which the window holds, so a side chat
  runs on behind the tab. The host lists them from its record, so they come
  back after a restart; only a conversation has the kind (a terminal session
  says why). An MCP app in a side chat draws as its tool's row: main serves an
  app's document for the session's own thread alone. `side-chats.spec.ts`
  runs it in the real app on the real host over a replay: `/side` offered,
  the side chat started with its message in the Side chats tab, the
  conversation unchanged and the keyboard still in its composer.
- **Subagents.** A subagent's row opens its own thread in the conversation's
  place (`OpenSubagent.tsx`, conversation-ui's `SubagentView`), on a host whose
  config says `subagentThreads`; on any other, rows open in place. The thread
  is followed over the conversation's own port, and nothing is ever written to
  it. Which ones are open is the held conversation's
  (`services/conversationSubagents.ts`), so a tab switch keeps them open, and
  letting the conversation go ends every follow. It follows what is open and
  the last `SUBAGENTS_KEPT_FOLLOWED` left. The header and the info panel read
  it through the registry (`useHeldSubagents`), which never opens a
  conversation. The composer is away meanwhile: its draft and a half-filled
  answer to a question are held (`composerDrafts.ts`), and text pasted for it
  brings the conversation back. Going back puts the keyboard on the subagent's
  row; a pane shown again with a subagent open puts it on that one's list. One
  press is one step: a held key's repeats and a double-click's second press do
  nothing to what took the first one's place. While the conversation waits for an approval or an
  answer, a strip in the subagent's view says so and goes there. A side chat's
  subagents open in place. `subagents.spec.ts` runs it in the real app on the
  real host over a replay; the website's demo holds recorded ones.
- **A conversation outlives its pane**, as a terminal does ("Terminals
  Outlive Their Views"): the window holds each session's client
  (`services/conversationRegistry.ts`), so a tab switch leaves it connected,
  the conversation runs on in the host, and a remount draws what it holds and
  follows on from its last sequence. The window lets one go when its session
  leaves the window's workspace (`useConversationHousekeeping`, in
  `MainContent`), and past `MAX_HELD_CONVERSATIONS` the one shown least
  recently that no pane shows; one let go opens again, from a snapshot, when
  it is shown. Each session's composer draft is held too
  (`components/Conversation/composerDrafts.ts`), in memory only, and
  outlives a workspace switch, as a terminal's text does: it goes only with
  its session (`keepSessionsOf`).
- **The folder question is the person's alone.** A `question` from main
  blocks the client (no attempt of its own) and takes the pane
  (`FolderQuestion`): the folder and what it would load, each on one line
  with anything invisible written out (`oneLine`), and two answers that take
  no keyboard as they are drawn, stay unarmed for `FOLDER_ANSWER_ARMING_MS`,
  and count only from a trusted press that began on them or a key. No
  default, no timer, no message answers it. The answer goes to main
  (`answerFolder`), which keeps it by the folder, and only then is the port
  asked for again. A `refused` waits, in main's words, for the person's Try
  again, or for the pane to be shown again, which asks again (a worktree
  that could not be rebuilt or a folder not there yet may not last);
  `unavailable` is tried again with backoff.
- **Signing in from a failed run.** A run that failed because its agent is
  signed out offers Sign in on its row, and then Resend message (conversation-ui's
  `ConversationSignIn`, `useConversationSignIn`). The window names the session
  and the failed run; main finds the harness in its own records and runs its
  CLI's own sign-in (`HarnessDriver.signInCommand`, `main/harnessSignIn/`),
  which opens the person's browser and keeps the credential itself. One runs
  at a time per harness, for ten minutes at most, in a process group that
  Cancel and quitting end. What it prints can hold the sign-in link, so it is
  never logged, and a window sees at most one line of it with every address
  taken out (`signInWords.ts`). Its state names the runs it was asked for, so
  a run that fails signed out later reads as signed out again. Only the
  person's press starts one, and only their press sends the message again
  (`sendAgain`).
- **Main follows every open conversation itself**, with or
  without a window on it, since a turn runs on in the host after its pane
  closes: `ConversationFollowers` gives each session `ConversationService`
  has open (`openSessions`, `onOpenedChange`) a headless
  `@consola/conversation-client` on ports of main's own, relayed to the
  session's socket as a window's are; it sends nothing of its own (a
  conductor's prompt and the person's resume at a usage limit's reset are
  the two commands it carries, below). Main's CommonJS
  cannot load the client's TypeScript source, so the follower
  (`machineHost/follower/conversationFollower.ts`) is one CommonJS bundle of
  its own (`scripts/bundle-follower.mjs`, run by `build:main`, beside main's
  compiled `machineHost/`), loaded at run time through `followerContract.ts`,
  which imports nothing; rerun the script after changing it in development.
  Without the bundle, conversations go unfollowed and read as `exited`. The
  follower reads each change of the thread down to `ConversationFacts`
  (`conversationFacts`): a turn under way is `working`, an approval or a
  question the composer would show is `needs-attention`, otherwise `ready`;
  a turn that failed on a usage limit, or on anything else; the first
  message; the title the host generated (the one that sets `titleRenamed`
  false); and when the person last acted (a message sent from a composer, a
  request answered). The session's side chats (`/side` and `/btw`)
  are followed the same way, each for as long as the host lists it
  (`followSideChats`), and fold into the session's facts (`withSideChats`): a
  question in one makes the session `needs-attention` (since the newest one
  asked), a turn in one makes it `working`, and the person's act in one is
  theirs; a usage-limit stop, a failure, the first message, the title and
  whether it ran stay the session thread's own, since a side chat neither
  names nor stops the session. `attention/ConversationAttention` hands them on: a
  status change to the receivers a terminal's steady status has
  (`TurnActivity`, `SessionSource`, `UsageLimitService`), unheld, since a
  thread is exact; a usage-limit stop once per run, and a failure, but none
  recorded before main began following it; the first message and title to
  the `SessionNamer`; the person's act to the `Snoozer`. `sessionStatus`
  reads a followed conversation's status before any terminal's, and one main
  does not follow is `exited`, as a terminal that is not running is. A
  follower carries two commands. One is a conductor's `send_prompt` to a
  conversation in its group (`ConversationFollowers.send`): queued behind
  whatever runs (`dispatchMode: 'queue'`), so it never steers a turn or
  answers a question, and sent as `creationSource: 'mcp'`, so it is never the
  person's act. The other is the person's resume of a run a usage limit
  stopped, which they asked for from the conversation's strip ("Resume at
  reset", below in "Usage Limits Are Asked of the CLI";
  `ConversationFollowers.resumeAfterLimit`): t3's Continue, a
  `message.dispatch` with `manualContinuationOfRunId` started at once, ids
  made of the run's so it runs once, sent as the person's
  (`creationSource: 'web'`). The orchestrator takes it only while that run is
  still the thread's latest and no request is pending, so it never answers a
  question either. A conversation not open on the host refuses both.
- **Tests.** The machine host's tests in main read the host's and the
  conversation packages' TypeScript source (the host's open-request reader,
  the frame cap, a conversation run through `conversation-client` in a test
  window, `machineConversation.test.ts`; main's attention, snoozes, usage
  limits and names from replays of t3's `simple`, `tool_call_denied_write`
  and `usage_limit` fixtures, the last with a resume at its reset that the
  host takes as t3's Continue, `conversationFollower.test.ts`), which main's
  CommonJS resolution cannot, so `tsconfig.main.json` leaves them out, with
  the follower's source, and `tsconfig.machine-tests.json` checks them. The
  desktop E2E `machine-host.spec.ts` runs the port's whole way in the real app, over a
  stand-in host (`tests/fixtures/machine-host.cjs`), and refuses an
  interactive session that ran in a terminal in a run with no host.
  `conversation.spec.ts`
  runs a conversation in the real app on the real host over a replay
  (`tests/fixtures/machine-host-replay.cjs`, `@consola/host`'s
  `replayMachine.ts` under the test runner's Node, `CONSOLA_E2E_NODE`): the
  folder question answered, a message answered, a switch away while the
  turn runs (the replay paced, `CONSOLA_TEST_REPLAY_PACE_MS`) and back that
  ends nothing, starts no terminal and opens no second port (main counts
  the ports it hands out in a test run), main reading the session working
  while the turn runs and finished after it, the session named from its
  thread, its row's menu with no Switch harness or Regenerate title, and a
  settle that shelves the conversation rather than delete it as empty;
  then a finished turn that folds to its answer and unfolds, its command's row
  opened to its output (the `command_output_streaming` fixture); a refusal that Try again, or the pane shown again, asks again, and a
  host that cannot start, after which new sessions are terminals.
  `open-in-changes.spec.ts` opens an edit's file in Changes there, over a
  replay whose Claude makes the edits it names (`CONSOLA_TEST_TOOL_CALLS`).
  `mcp-app.spec.ts` runs the same host over its MCP app replay
  (`CONSOLA_E2E_REPLAY`, `CONSOLA_TEST_MCP_APP`), whose app's document is a
  probe: drawn from main's scheme at an opaque origin, it reads no cookie,
  storage, page or bridge, opens no popup and does not move the window; main
  serves it with its tool's policy, on the windows' session alone; a link it
  asks for opens in the default browser from a press of its button, with no
  question, while one asked before any click, a second one from the same
  click and one asked once the person clicked away are refused; and a link
  off its document stops it. On the same replay, a link in the person's
  message opens in the default browser by default, in the session's Browser
  tab once "Open links in" is Consola, and in the default browser again for
  a ⌘-click; and its menu, with "Open links in" left on the default
  browser, opens it in the session's Browser tab, in the default browser,
  or copies it to the clipboard.

## A Conversation Can Work in Its Own Worktree

A first message may ask the machine host for a worktree of the
conversation's own (`packages/host/AGENTS.md`, "A conversation's own
worktree"). Its run waits `preparing` until the host has made the worktree
and bound the thread to it, then starts there.

- **Only in main's managed folder.** Main starts the host with
  `--worktrees-dir` (`WorktreeService.worktreeRoot`, made first, left out when
  it cannot be made), so every conversation's worktree is a direct child of
  the folder cleanup manages, `<repo>-<8 hex>` on a `consola/` branch named
  from the first message. A host started without it makes none, and the pane
  offers none.
- **The thread says where it works; main follows.** The host binds the
  thread (`worktreePath`, `branch`) and main follows that into `agentCwd`
  ("Git State Belongs to the Checkout"). `ConversationService.sessionFolder`
  stays `cwd`, so the host's project and the folder answer stay keyed on the
  session's folder.
- **One way in.** The agent's `consola_worktree_handoff` moves a running
  conversation into a new worktree, the next turn there;
  `consola_worktree_status` and `consola_worktree_list` only read. They are
  the machine host's, for a session's own thread, never a side chat's.
  Claude's own `EnterWorktree` and `ExitWorktree` are off in every
  conversation, since they move the process into a folder nothing follows. A
  `git worktree add` through the shell still works; the handoff's description
  only steers agents away from it.
- **A worktree's branch is not trusted.** It may hold commits the person
  never saw, so a Claude thread there loads project settings, hooks,
  `.mcp.json` and skills from the project root (`projectConfigRoot`: a Claude
  Code that does not know the option fails the turn rather than load the
  branch's), and a Codex thread holds the worktree and its repository
  untrusted, though the branch's skills still load
  (`packages/harness-codex/AGENTS.md`, "A thread in a worktree"). No hook of
  the repository runs while the worktree is made, and no submodule is checked
  out: one would be a nested repository, which keeps the tree from every
  cleanup rule. An agent that runs `git submodule update --init` itself gets
  exactly that.
- **Main rebuilds; the host never restores.** A worktree that went missing
  comes back only through main's rebuild before an open ("Worktrees Are
  Removed, Sessions Stay"), at its recorded commit. Main reads the host's
  worktrees (`GET /machine/worktrees`, main's alone) before it removes one,
  and stopping a session (`SessionRemover.stop`) closes its conversation on
  the host.
- **The checkout strip** (conversation-ui's "The checkout strip") sits under
  an empty conversation's box: Current checkout, New worktree (from a base
  among the repository's branches, with "Start from origin" only where there
  is a remote) and Previous worktree (the managed worktree of the same
  repository that another session was last active in). Main decides what is
  offered (`conversation:checkout-options`): a worktree only on a host
  started with the folder, for a repository's top folder that is not itself a
  worktree; a folder that is no repository gets no strip. It starts on the
  workspace's choice (`Workspace.conversationCheckout`, Settings › General,
  "New conversations start in"), holds each session's choice in memory until
  the session goes (`checkoutChoice.ts`), and takes no keyboard.
- **Never the current checkout by default.** Where the workspace's choice is
  New worktree and main's options are not read yet, the first message waits
  (Try again once the read failed): sent, it would start the agent in the
  checkout the person chose to keep apart.
- **The setup card** above the box shows the stages, with Cancel and "Work in
  the current checkout" while the worktree is made, and Retry and "Work in the
  current checkout" after a failure, which it reads from the thread, so a
  restart still shows it. A Stop during the setup fails the run, so the card
  can act. From the first message on there is no strip: the info panel and
  the sidebar say where the conversation works. The website's demo draws
  neither.
- **Tests.** `conversation-worktree.spec.ts` runs it in the real app on the
  real host over a replay, through the worktree's removal with its deleted
  session, an orphan left by the sweep until Clean up now, and a removal a
  delete wanted taken once the process that kept it left.
