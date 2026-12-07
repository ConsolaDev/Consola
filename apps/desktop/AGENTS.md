# apps/desktop

The Electron app (`consola`). The root `AGENTS.md` holds its architecture:
the three processes, the bridge, the side panel, terminals, conversations.
This file holds how it is tested. Read it before writing or moving a test.

## Testing

### The rules

- **Test at the lowest layer that fails when the behaviour breaks**, and
  never again in a wrapper around it. A pure function gets a unit test; the
  component that calls it gets a test only for what the call cannot show.
- **A browser test only when the behaviour needs a browser**: layout and the
  app's CSS, real focus and keys, xterm, a pointer drag, a canvas.
- **E2E only for what needs the real app**: the Electron shell (windows,
  menus, accelerators), IPC across main, preload and renderer, a PTY, a
  `<webview>` and CDP, the machine host process, a relaunch on a real
  profile, or a flow across processes.
- **No fixed sleeps.** Wait on a condition: `expect.poll`, `expect.element`,
  Playwright's own waiting. A check that something did not happen first
  waits for what would have caused it (a frame, the call before it).
- **A new test must fail when its behaviour breaks.** Break the code it
  guards, watch the test fail, then put the code back.
- **Moving an E2E test down** means writing the lower test first, seeing it
  fail on broken code, and deleting the E2E test in the same pull request.
  Keep a thin E2E test only for wiring nothing lower proves.

### The layers

| Layer | Files | Runs in | For |
|---|---|---|---|
| Unit | `src/**/*.test.ts` | Node (Vitest project `unit`) | main, shared, pure renderer functions, stores with their bridges mocked, `renderToStaticMarkup` |
| Renderer browser | `src/renderer/**/*.browser.test.tsx` | Playwright's Chromium (Vitest project `browser`) | components and hooks that need a real page |
| Packages | each package's own | its own config | a workspace package's behaviour (the engine, conversation-ui's view, the host), never through the desktop |
| E2E | `tests/e2e/*.spec.ts` | the built app, Playwright over Electron | the shell, IPC, whole-app flows |

The unit project keeps its isolation from the person's own agent CLIs
(`realCliIsolation.setup.ts`, `pool: 'forks'`; the root `AGENTS.md` says
why). E2E runs in its own workflow (root `AGENTS.md`, "CI").

```bash
pnpm --filter consola test                 # both Vitest projects
pnpm --filter consola test:unit            # Node only
pnpm --filter consola test:browser         # the renderer in Chromium only
pnpm --filter consola run setup:browser    # once: Playwright's Chromium
pnpm --filter consola exec vitest run --project browser src/renderer/components/Views
pnpm run test:e2e                          # from the root: builds, then the E2E suite
```

CI's Desktop job (macOS) runs `setup:browser`, with Playwright's browser
folder cached by its version, then `pnpm --filter consola test`, both
projects. The release workflow runs every `setup:browser` of the desktop's
graph before its tests. The browser project takes about 7 seconds for its
first six files.

### Why a real browser, and why Vitest 4

jsdom has no layout, no boxes from CSS, no canvas, no resize observer and
no trusted keys (a held key's `repeat` included), and xterm cannot draw in
it. The tests that move down from E2E need all of those, so the renderer's
tests run in Vitest's browser mode on Playwright's Chromium, Electron's
engine.

`@consola/conversation-ui` tests the same way on Vite+ (Vitest 5 on Vite 8,
t3's toolchain). The desktop does not: its browser project extends the
renderer's own `vite.config.ts` (Vite 7, React's plugin, the bundle guard
first), so a test page is built exactly as the app is. Vite+'s Playwright
provider needs Vitest 5, which the desktop's Vitest 4 would stand in for.
Move `@vitest/browser-playwright` with `vitest`: they must be the same
version. `playwright` is pinned at the version conversation-ui and the
website use, so one Chromium serves all three.

### Writing a renderer browser test

**The file.** `*.browser.test.tsx` beside the code it tests. It imports
`describe`, `it` and `expect` from `vitest`, and `page`, `userEvent` and
`commands` from `vitest/browser`. Files run one at a time
(`fileParallelism: false`): a test of where the keyboard is needs the one
focused page to itself.

**The page.** `testing/setup.ts` runs first in every file's page, in this
order: it pins `navigator.platform` to macOS (`testing/platform.ts`), then
installs the fake bridge, both before any renderer module loads, since some
read one as they load. After each test it unmounts what was drawn, lets go
of held conversations, resets the fake bridge, puts every zustand store back
to its first state (`testing/stores.ts` finds them all) and clears storage.

**The fake bridge** (`testing/fakeBridge.ts`, used as `fake` from
`testing/bridge.ts`) stands in for every `window.*API`:

- `fake.world` is what main would hold: workspaces, harnesses, attention,
  preferences, git status, checkouts, branch facts, diffs, files, the Inbox,
  work item details, a branch's pull request. The default answers read it.
- `fake.script('gitAPI', { getStatus: ... })` replaces methods until the
  test ends: a held answer (`deferred()`, settled when the test says), a
  failure, a different shape.
- `fake.calls('gitAPI', 'getStatus')` lists every call's arguments.
- `fake.emit('terminalAPI', 'onData', message)` pushes as main's channel
  would; `fake.publishWorkspaces()` pushes `world.workspaces`.
- Record writes (`workspaceAPI.updateSession` and the like) and preference
  writes (`preferencesAPI.setLinkTarget` and the like) change the world and
  push it back, without main's field filters, which main's own tests prove. Reads answer neutrally (nothing changed, nothing found).
  What needs a decision (a harness switch, a commit, an automation's write)
  throws until the test scripts it.

It is typed by `Bridge` (`types/bridge.ts`), as the website's demo
(`apps/website/demo/mock.ts`) is, so a bridge or a member added to the app
is a type error in both until each answers it. The in-app browser's
stand-in (`testing/browserStandIn.ts`) is shared with the demo, so it
imports nothing but `shared/`. No module of the app imports `testing/`
(`testing/boundary.test.ts`): the build follows imports from `main.tsx`.

**Seeding.** `seed(world)` (`testing/seed.ts`) puts what main holds into the
fake and hydrates the stores through their own functions, as `main.tsx`
does before its first render. State only the renderer keeps (the side
panel's layout, the navigation) is set through each store's own actions
afterwards: `useSidePanelStore.getState().openKind('changes')`. Records come
from `testing/builders.ts` (`workspaceWithSessions`, `sessionFixture`,
`harnessFixture`: the fictional `sprocket` org's `catalog-portal`), which
holds no browser, so unit tests build with it too
(`CommandPalette/buildItems.test.ts`).

**Mounting** (`testing/mount.tsx`). Each helper seeds, points the window at
a workspace and session through the navigation store's actions, and draws
inside the providers `router.tsx` uses and the layout's own grid:

- `renderContentView(seed)`: a session's pane (`ContentView`: the terminal,
  the info panel, the side panel) and `BrowserHost` beside it.
- `renderSidebar(seed)`, `renderSettings({ section })`.
- `renderApp(seed)`: the whole window (`Layout`), the window's chords
  (`useKeyboardShortcuts`) included. Use it for a chord, or for something
  that crosses parts; a narrower helper otherwise.

Each takes `{ world, workspaceId, sessionId, strict }` and returns the drawn
container with `workspace()` and `session()` (the records as the store holds
them now). With no workspaces, the world holds one with one terminal
session. A conversation session (`onMachineHost`) draws its real pane over a
fake `SessionConversation` (`testing/conversation.ts`), held where the pane
looks first, so no port opens; `conversations.get(sessionId)` gives it, with
the commands it was sent and `setView` to move its thread. `render(ui)`
(`testing/render.tsx`) draws one component inside the app's theme and
stylesheets.

**Waiting.** There is no `act`: the page renders as the app does. The first
render is synchronous; for everything after (a bridge's answer, a lazy
chunk, a store change), wait for what it draws: `expect.poll(() => ...)`,
`await expect.element(page.getByRole('tab', { name: 'Changes' })).toHaveFocus()`.
`frames()` waits for layout a frame after a render (a resize observer,
react-resizable-panels). React's StrictMode is off, as in the app's build,
so a count of calls is the app's; pass `strict: true` to mount it.

**Keys and pointer.** `userEvent.keyboard('{Delete}')` presses a key.
Vitest lets go of a key before it presses it again, so a held key
(`event.repeat`) needs `holdKey` and `releaseKey` (`testing/keys.ts`),
Playwright's own keyboard run as commands by `vitest.config.ts`. Pointer
drags (dnd-kit, a separator) have no helper yet: Playwright's mouse works in
the outer page, so a command for it must map coordinates through the test
iframe's box.

**The window.** The page is 1280×800. `await page.viewport(width, height)`
resizes it; set it back in an `afterEach`
(`Views/sessionPaneLayout.browser.test.tsx`).

**The platform.** Always macOS, whatever the computer: Consola ships on
macOS alone, CI runs on it, and `utils/platform.ts` reads the platform once,
as it loads. A test of the other platform's branch tests the function that
takes a platform (`shared/shortcuts.ts`) in a unit test. Making the
platform injectable is the change for a test that cannot.

**What leaks.** A module that keeps state outside zustand (the in-flight
reads of `checkoutStore`, `branchFactsStore`, `branchPullRequestStore` and
`workItemDetailsStore`, `toastStore`'s timers) is not reset. A test waits
for the reads it starts to draw before it ends. A module-level cache that
leaks from one test into the next gets a reset that `setup.ts` calls.

**Dependencies.** `optimizeDeps.entries` (`vitest.config.ts`) names the
app's entry, `testing/` and the tests, so Vite optimises every dependency
before the first test. One found later reloads the page and fails the file
("Vite unexpectedly reloaded a test"): an import the entries do not reach.

**The bundle guard.** The test server runs the renderer's bundle guard
(`tools/closed-source-sdks.mjs`), so no test brings a closed-source agent
SDK, a harness's Node side or the host into the renderer
(`testing/bundleGuard.browser.test.tsx` asks the server itself).

**What a fake cannot prove.** A test that counts the fake's calls proves
the renderer asks nothing; it cannot prove main stays quiet. What only main
does is main's unit tests', or E2E's.
