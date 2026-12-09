# The in-app browser

Where pages live, and how an agent uses them without taking them from the person.

## Pages Live in One Place

The in-app browser's pages are `<webview>` guests, and Electron destroys the
guest of an element that moves. So no page lives in the Browser tab, which
unmounts whenever it goes behind another tab, its group is hidden, the side
panel hides, or an overlay covers it, and remounts on every session switch:
`BrowserHost`, at the layout's root, holds every page of the window's
workspace in one parent, in creation order (`hostOrder`), and only ever adds
or removes one. The tab's slot only says where to draw. A page out of sight
is `display: none`, or painting but `inert` while an agent reads it
(`pagePresence`), never `visibility: hidden`, after which Electron 43 can
leave a macOS guest blank for good. DevTools open in a window of their own
(`mode: 'detach'`), so the page keeps its whole slot.

- **Main decides what a guest is.** `will-attach-webview` asks `decideAttach`
  (`browser/guestPolicy.ts`): a partition of one of the workspace's
  profiles, a web address (or `about:blank`), and preferences built from
  nothing (sandboxed, no preload, no nested `<webview>`, `zoomFactor: 1`),
  never copied from the element. Nothing the renderer puts on it is
  trusted; binding a guest to a tab is checked again (`decideGuestBinding`),
  and every later navigation goes through main (`browserBridge.navigate`),
  never `<webview>.src`.
- **The address bar opens a web address or searches with the person's
  engine.** `resolveAddressInput` opens an http or https address as typed,
  refuses every other scheme, and makes anything else a search with the
  engine chosen in Settings › Browser › Search engine
  (`Preferences.browserSearchEngine`: t3's six, DuckDuckGo by default, or
  Custom), read at each search (`searchUrlTemplateFor`): by the window's bar,
  and by main for an agent's `consola_browser_open` and `_navigate`. A custom
  URL (`browserCustomSearchUrl`, kept when the person picks another engine)
  is used only while it is http or https with `%s` outside its host and
  credentials (`isValidSearchUrlTemplate`); until then searches use
  DuckDuckGo, and Settings says so.
- **Only a Consola window's main frame may call IPC.** Handlers register
  through `guardedIpc` (`isTrustedSender`), the second wall behind "no
  preload", so neither has to be right alone. A page's popup is a
  `BrowserWindow` too, so "a Consola window" means one `createWindow`
  registered (`isConsolaContents`), and broadcasts go through
  `consolaWindows()`, never `BrowserWindow.getAllWindows()`.
- **Logins are per workspace and profile.** Each browser profile has a
  partition of its own in each workspace (`browserProfilePartition`):
  Default keeps the workspace's `persist:consola-browser-<workspaceId>`
  (`browserPartitionFor`), a profile of the person's has
  `persist:consola-browser-<workspaceId>-p-<profileId>`, and Incognito
  `consola-browser-<workspaceId>-incognito`, in memory only. Every partition
  used gets the permission, device, screen-sharing and download rules
  `configurePartition` (`sessionPolicy.ts`) sets once, one made only to be
  cleared included. Navigation and popups are guarded per guest
  (`secureGuest`, `installPopupPolicy`), certificates per page (approvals
  are the workspace's, shared by its profiles).
- **Profiles are t3code's, kept per workspace.** One list for the app
  (`browserProfiles.ts`, in `preferences.json`: `browserProfiles`, at most
  24, and `browserDefaultProfileId`), two built in (Default; Incognito, never
  the default), made, renamed, set as the default, cleared and removed in
  Settings › Browser (`BrowserProfilesOption`, `browserProfileIpc`). Main
  makes every id and name and decides every partition: `decideAttach` takes
  only a partition of a profile that exists, of the window's workspace (the
  profiles reach it through `knowBrowserProfiles`), `did-attach-webview`
  takes only one it vetted for that workspace, and binding to a tab only the
  partition of the tab's own profile (`partitionForTab`,
  `decideGuestBinding`). A tab's profile is fixed when it opens
  (`BrowserTab.profileId`, absent for Default): a new tab, an agent's
  included, opens in the person's default; the tab strip's "Open browser in
  a profile" in any; a page's new tab in its opener's, as its popup window
  is. The toolbar names a tab's profile when it is not the default
  (`profileBadge`). Incognito tabs are never written to `browser-state.json`
  nor their visits to the history, so a relaunch brings none back. "Clear
  browsing data" clears every profile's partition of the workspace, and a
  deleted workspace's go too. Clearing a profile clears its partition in
  every workspace, its pages left open; removing one closes its tabs first,
  clears its partition in every workspace, and only then forgets it, so a
  failed clear can be tried again. A tab whose profile no run knows is
  closed at launch.
- **Electron says yes for a page unless told no.** Left alone it hands a
  page the first client certificate in the system store and the first
  matching Bluetooth device, and lets its `beforeunload` keep it.
  `refusePageRequests` answers each no on every guest (`secureGuest`) and
  every popup (`hardenPopup`); a new request Electron answers itself goes
  there. A page never holds an unload: main's own ending of it
  (`destroyGuest`'s blanking, the navigation guard's revert) must go through.
- **A page does not outlive its window. The tab list does.** Unlike a PTY, a
  guest needs a DOM element in a window, so a window that closes or changes
  workspace takes its pages (`detachWindow`). Main owns the tabs
  (`BrowserService`), saves them in `browser-state.json` and pushes changes to
  the workspace's window; a page reloads from its address when shown. Main
  decides which tabs have a page (`LivePages`, `decideLive`): one hidden for
  `HIDDEN_UNLOAD_MS` (15 minutes) unloads, and past `MAX_LIVE_PAGES` (8) the
  least recently shown goes, never the visible page or one an agent's call
  holds. Tabs go with the session, logins with the workspace
  (`destroyWorkspace`), its pages ended first (`destroyGuest`) so none writes
  the cleared partitions. A tab on an address also keeps a session that never
  had a message from being removed as empty (`browsedIn`,
  `EmptySessionReaper`): the person used it.
- **A page is sized where it is.** Each tab has a viewport, t3's
  (`shared/browserViewport.ts`): filling the panel (no `BrowserTab.viewport`),
  Responsive, or one of Chromium DevTools' devices, 240 to 3840 a side and no
  larger than a 4K screen. Main keeps it with the tab (`browser:set-viewport`,
  checked against the window's workspace like every tab call, and not the
  person's input on the tab: the page neither moves nor loads), and starts
  every new tab, the person's or an agent's, in whichever profile, at
  Settings › Browser's Default browser viewport
  (`Preferences.browserDefaultViewport`). A tab's size and its profile are
  kept side by side in `browser-state.json`, an Incognito tab's neither. The
  window lays a sized page out at that size and scales it down to fit,
  centred, in CSS on the element it already has
  (`resolveBrowserViewportLayout`, custom properties on `.browser-page`, the
  `.browser-page-frame` every page has, fill or not), never by moving or
  remaking it, so the page's own `innerWidth` and
  `innerHeight`, which agents read and capture, are the viewport's. A zoomed
  tab's element is grown by its own zoom over the window's, as t3's is
  (`resolveBrowserLayoutZoomFactor`, `useBrowserLayoutZoomFactor`, the window's
  read through `browserBridge.windowZoomFactor`), so at any zoom the page still
  lays out at its viewport, and Responsive is sized in the page's pixels. A page
  an agent reads keeps full detail while scaled
  (`resolveBrowserViewportTransform`).
  The device toolbar (`BrowserDeviceToolbar`: a device, the size, the ratio
  lock, rotate, ×) shows above the slot while the tab has a size; More › Show
  device toolbar gives it the default size, or Responsive at what the slot
  holds. `browser-viewport.spec.ts` sees a page's own size follow it, in place,
  and an agent read and capture the page at it.
- **A page ends when its window removes the element**, once a snapshot stops
  calling the tab `live`; until then main blanks it (`destroyGuest`). Never
  `close()` a loaded guest: on Electron 43 that ends only main's handle while
  the page runs on, and a `window.open` from it then takes main down. Only a
  guest refused as it attaches, still on its first load, is stopped and closed
  (`installGuestPolicy`).
- **A tab keeps its own zoom and colour scheme** (t3code's model, not
  Chrome's per-site zoom): `BrowserTab.zoom`, one of t3's seventeen levels
  (`BROWSER_ZOOM_LEVELS`, 25% to 500%), and `BrowserTab.appearance`
  (`system`, `light`, `dark`), both kept in `browser-state.json`. A new tab
  takes the person's defaults (Settings › Browser, `Preferences.browserDefaultZoom`
  and `browserDefaultAppearance`), and a change of default reaches only tabs
  opened after it. Its zoom changes only by the More menu's zoom and the
  browser's ⌘+, ⌘- and ⌘0 (`BrowserService.zoom`, `stepZoom`); no agent tool
  zooms.
  - **Zoom.** Electron 43 keys a page's zoom by its site within a partition, so
    two tabs on one site would share one. A guest's new document gets a zoom
    of its own frame instead only while the window showing it has one, and
    only for a guest with a `zoomFactor`: the preload holds the window's zoom
    on its own document (`webFrame.setZoomLevel`), and `decideAttach` gives
    every guest `zoomFactor: 1`. Each new document then starts at the window's
    zoom, set by Electron after the navigation's listeners, so main puts the
    tab's zoom on it right after (`applyZoom`, on `did-navigate` via
    `setImmediate`, and as the page binds). Electron 44's
    `zoomMode: 'isolated'` web preference does this directly; on that upgrade,
    use it and drop the preload's hold. Clearing browsing data leaves zoom
    alone: it is the tab's, not the site's.
  - **The window's zoom** reaches every page it shows, and Chromium no longer
    shares it between windows or keeps it. So View › Zoom In, Zoom Out and
    Actual Size are main's own (`appZoom.ts`), not Electron's roles: every
    Consola window steps to one level, kept in `Preferences.appZoomLevel`
    (each window starts at it, `--consola-zoom`), and every tab's zoom goes
    back on its page after (`reapplyZoom`). A page with the keyboard steps its
    tab's zoom instead; anything else (a popup, DevTools) steps alone.
  - **Colour scheme.** No Electron API sets one per page (`nativeTheme` would
    restyle the app), so main tells the page over CDP
    (`Emulation.setEmulatedMedia`, `prefers-color-scheme`; `system` lifts it).
    That lasts only while the session that set it does, so main holds one
    attachment to each page's debugger for the page's whole life
    (`PageDebuggers`), from the moment it attaches, before its first document
    draws (with the scheme the tabs it may be agree on, `startingLookFor`),
    then its tab's as it binds. The page keeps one scheme, whoever set it
    last, so main sets it again after attaching again (Chromium ended the
    attachment; at most `MAX_REATTACHES` a minute) and after the person's
    DevTools close (while open, DevTools' own Rendering choice stands).
- **Three Electron traps.** Never stop or load a page inside its own navigation
  event, which takes the app down (`guardNavigation` waits for it to return).
  Read a web contents' `id` once, as it is created: a destroyed one throws on
  `.id`, and in an event handler the throw is swallowed and the entry leaks.
  It throws on almost any other read too, so each watcher of a page runs on
  its own (`isolated`): one that throws must not stop the others.
- **A page keeps its own keys.** A page or popup with the keyboard gets them
  on its own web contents, so a key rule on the window's, or in the renderer's
  keydown, never hears them. Main takes the app's chords
  (`forwardedShortcutFor`) from each page (`forwardGuestShortcuts`) and sends
  them on `browser:shortcut` to `useKeyboardShortcuts`; a popup closes itself
  on ⌘W (`popupWindows.ts`), and pages and popups share their window's ⌘Q
  guard (`createQuitShortcut`, `shareQuitGuard`). ⌘W closes a browser tab only
  with the keyboard in the browser (`closeShortcut.ts`): a page's ⌘W arrives
  with its tab, and the window's own counts when focus is in the panel, over
  a page or in the toolbar's menu (`keyboardPlaceOf`). After a close the
  keyboard stays in the panel (`browserPanelFocusStore.ts`), so the next ⌘W
  closes the next tab, and with no tab left it closes nothing, not the
  side panel's Browser tab either. With the keyboard anywhere else, ⌘W
  closes no page: it closes the side panel's front tab ("The Side Panel
  Holds Tabs"), which may be the Browser tab, and its pages stay. Under a
  modal dialog it closes neither. A new window-level shortcut must join the
  forwarded set, or be attached to pages and popups, or it is dead in a
  page. A key taken for the app is still the person's input on the tab.

## Agents Use Pages Without Taking Them

An agent uses its session's tabs through the `consola_browser_*` tools, plain
MCP tools, so nothing branches on a driver id; the tabs are the session's, so
a harness switch leaves them alone. A tab an agent opens is in the person's
default browser profile, as a new tab of theirs is; no tool names a profile
yet.

- **Tool authority comes from the endpoint.** The tools are on the session's
  own MCP server (`buildSessionServer`, `browserTools.addTo`), so the caller
  is the session bound to the socket, never an argument, and a tool reaches
  only its tabs (`CallerAccess.tab`). The socket and its token are in a file
  any process of the person's can read, so this boundary, between sessions
  and between a workspace with agent access on and one with it off, holds
  against mistakes, not against an agent with a shell that goes looking.
  `browserRefusal` is the one access rule: no tools for a session with a
  tool policy or a workspace with agent access off. A workspace's access is
  its own On or Off (`Workspace.browserAgentAccess`), or, where it gives
  none, the app's Agent browser access in Settings › Browser
  (`Preferences.agentBrowserAccess`, on by default), as t3's projects
  follow its own (`agentBrowserAccessFor`). The server is built when the CLI
  connects, so turning access on reaches a session at its next start; every
  call asks again, and again once the page answers (`stillAllowed`). Turning
  it off at either level, the app's included, closes the agents' connections
  to their pages at once (`closeConnectionsWithoutAccess`, on every workspace
  and preferences change). An agent's navigation goes through
  `BrowserService` by the person's address rules, never Playwright's.
- **Playwright drives one page, in process.** `PageDriver` hands
  `playwright-core` a `CdpRelay`, a `ConnectOverCDPTransport` over the guest's
  `webContents.debugger`. Nothing listens on a port: never
  `--remote-debugging-port`, which would expose every window, and never a
  WebSocket. Chromium answers a page's CDP session for the whole app, so
  `cdpRelayProtocol.ts` is the wall, an allow-list: a command it does not
  name (`FORWARDED_COMMANDS`) is refused, and logged. Within it: one page and
  nothing past it (other targets, every site's cookies, where downloads go),
  no files for the page, no bringing it to front or closing it, no address
  but http or https. It also swallows Playwright's focus emulation (main's,
  on only while an act runs) and media emulation (the tab's colour scheme is
  main's), and hides a held dialog from it (it would dismiss it at once).
  When Playwright needs a command, ask what it reaches first; never widen the
  list just to make Playwright work.
- **The relay shares main's attachment.** The page's debugger is main's for
  the page's whole life (`PageDebuggers`, which keeps the tab's colour scheme
  through it). The relay never attaches or detaches it: it opens a session of
  its own on the page through it (`Target.attachToTarget`, flattened), which
  it presents to Playwright as the page's, and ends that session as it
  closes, taking whatever Playwright set up with it and leaving main's.
  Nothing of main's session reaches Playwright and nothing of Playwright's
  goes to it; the allow-list holds every command on the agent's session and
  its frames' sessions as before. Focus emulation is sent on the agent's
  session, so it ends with it.
- **A page cannot fill main's memory through an agent.** Page text main keeps
  (a console error, a dialog's message) is a copy (`cutCopy`), never a slice,
  which keeps the whole original alive. An agent's connection has a budget
  in events and size (`relayBudget`); past it the relay closes the connection.
- **Agent input never takes the person's keyboard or the window's focus.**
  Chromium sends a guest's CDP keys and text to whatever the window has
  focused (the terminal, say), and a CDP press would focus the page in the
  window and count as the person's. So the relay refuses all `Input` but a
  buttonless mouse move or wheel (`inputRefusal`), and acts click and type in
  the page with synthetic events (`pageInput.ts`, whose functions run in the
  page and use nothing from the module, not even a constant); a page that
  insists on a real press may ignore them. An agent's script carries no user
  gesture (`withoutUserGesture`), so it opens no file chooser or fullscreen,
  and a popup window needs the person's press (`decidePopup`). Nothing an
  agent does focuses the window or the page's web contents; an act's in-page
  `focus()` moves only the page's focus. Its tabs open behind the one
  showing; its use marks the tab, and sets the Browser kind's mark.
- **A page an agent opens is shown, if the person lets it** (t3code's
  auto-show floating preview, adapted). With Settings › Browser › "Show the
  browser when an agent opens a page" on (`Preferences.autoShowBrowser`, the
  default), a tab an agent opens with `consola_browser_open` brings its
  session's side panel and Browser tab forward on that tab, unless the agent
  passes `open: false`; off, nothing is shown. Main opens the tab behind and
  says so on the push that adds it (`BrowserSnapshotMessage.reveal`), only to
  the window holding the session's workspace. That window reads the setting
  then (`revealAgentTab`), makes the tab the one showing (`activate`, never
  the person's input on it) and fronts the Browser kind in that session's
  panel alone (`sidePanelStore.showKind`), which counts no use and asks for
  no keyboard. So the keyboard stays where it was, the window and the page
  are not focused, the window's front session stays, and no other session's
  panel moves. A move, an act, or a tab its page opens shows nothing. t3's
  floating of a page when the person closes the right panel has no
  counterpart: Consola floats nothing.
- **The person comes first.** Their input on a tab (`PersonInput.noteInput`)
  is a key or button going down in its page, or a move or answer they make
  from Consola's controls (`personNavigated`: an address, back, forward,
  reload, "Continue anyway" past a certificate, a sign-in answered or
  cancelled), never the window's automatic retry, a timer on a channel of its
  own that records nothing. An act, evaluate, move or close gives way for
  `PERSON_INPUT_GUARD_MS` after it (`giveWay`), which must outlast the user
  activation a real press leaves, or the agent's script could spend it. A tab
  is in its opener's hands until the other takes it: the agent by moving it,
  acting or evaluating on it, answering its dialog, or a call that has to load
  its page (`noteAgentUse`); the person by their input. A download is decided
  in this order (`downloadRefusal`): none from a tab in the agent's hands;
  none while a save dialog already waits in the session; the person's input
  on the tab within the guard pays for one; else the session gets one
  uninvited download until the person's next input on any of its tabs. A tab
  its page opens is the person's, and shown, after their input on the opener
  within the guard; else it opens behind, the agent's if the opener is in the
  agent's hands, was opened by one, or has a call on it (`placePopupTab`). A
  new tool or control that moves a tab, acts or answers on it, or loads its
  page for an agent must record one or the other, or downloads go by the
  wrong hands, or an agent acts over the person; looking takes nothing.
  DevTools open on a page shuts the agent out.
- **Page content is untrusted.** A page can carry text written to instruct the
  agent, and the agent has a shell. Every answer with page text opens with
  `UNTRUSTED_NOTE`, and each string the page chose stays on one line
  (`quoted`), so it cannot pose as Consola's. What an in-page function
  returns is the page's to shape, so main validates it before wording an
  answer (`readFillOutcome`).
- **A dialog is held for the agent, not shown** (`PageDialogs`), only while
  `shouldHoldDialog` allows: the session may use the browser, an agent is
  connected, the person gave no input on the tab within the guard, and the tab
  is in the agent's hands or off screen. A press in the tab hands it to the
  person; the connection ending, or `DIALOG_HOLD_MS` (60 s), dismisses it. It
  rests on Electron's internal `-run-dialog` event: unless `takeOver` finds
  exactly one listener, it warns and leaves the page to native boxes. On a new
  Electron, check by hand first: raise a `confirm()` on an agent's tab in a
  normal run and see no `takeOver` warning logged, no box while the agent
  holds the tab, and a press in the tab hand it to Electron's box. Only then
  rely on the held confirm in `tests/e2e/browser-agent-safety.spec.ts`, which
  stops on a new Electron major until the check is done and
  `DIALOG_TAKEOVER_VERIFIED_ELECTRON_MAJOR` (`screenGuard.ts`) is moved to it.
  Its screen guard (`keepOffScreen`) swaps the listener for a recorder only if
  it finds exactly one, and otherwise stops the test before any dialog
  (`expectOffScreen`). It cannot see Electron also show dialogs another way
  (nothing asserts on a box on screen), nor what Electron's listener does with
  a dialog handed back, which the recorder stands in for.
