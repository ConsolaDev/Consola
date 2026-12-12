# The desktop app's shape

How the three processes are laid out, how the renderer reaches Electron, and what the build writes.

## Three-Process Structure

```
src/main/           → Electron main process (Node.js, CommonJS output)
src/preload/        → Context bridge (exposes APIs to renderer)
src/renderer/       → React frontend (Vite, ESM)
src/shared/         → Shared types and IPC channel constants
```

## Main Process Key Files
- `index.ts` - App lifecycle, window management
- `ipc-handlers.ts` - All IPC message routing
- `TerminalService.ts` - One session's PTY, prompt delivery
- `TerminalManager.ts` - Owns a TerminalService per session, forwards events
- `ScreenModel.ts` - Headless xterm mirroring what a PTY displays
- `LoginEnvironment.ts` - The ambient login-shell environment, shared by every driver
- `drivers/` - One driver per agent CLI, for what runs in a terminal: binary resolution, argv, env, health probe
- `ClaudeSessionIndex.ts` - Reads Claude's own transcripts
- `HarnessCapabilitiesCache.ts` - Remembers what each harness said it can offer
- `harnessSwitch/` - Moves a session onto another harness: plan, handoff documents, `HarnessSwitcher`
- `sessionTitles/` - Names sessions automatically: `SessionNamer`, title text and prompts
- `worktreeCleanup/` - Removes Consola's worktrees when their work is done, and rebuilds them: `policy.judge`, `WorktreeExecutor`, `WorktreeRebuilder`, the sweep
- `browser/` - The in-app browser's tabs and pages, and the agent's tools on them: `BrowserService`, `guestPolicy`, `PageDebuggers`, `PageDriver` over `CdpRelay`, `browserTools`
- `machineHost/` - Starts the machine host and relays each window's port to one session's socket: `MachineHostProcess`, `ConversationService`, `relay`, `FolderAnswerStore`; and follows each conversation open there for main itself: `ConversationFollowers`, the bundled `follower/`

## Renderer Organization
- `components/` - React components with co-located `styles.css`
- `stores/` - Zustand stores (agentStore, workspaceStore, navigationStore, etc.)
- `services/` - Bridge services for Electron API access
- `hooks/` - Custom React hooks

## Electron IPC Bridge Pattern

**Always use bridge services** to access Electron APIs - never access `window.*API` directly.

```typescript
// Correct - use the bridge
import { dialogBridge } from '../../services/dialogBridge';
const result = await dialogBridge.selectFolder();

// Wrong - direct window access
const result = await window.dialogAPI.selectFolder();
```

Bridge services are in `src/renderer/services/`:
- `terminalBridge.ts` - Session terminals
- `shellBridge.ts` - A session's shells, one per Terminal tab: attach, input, what runs in one, and closing it
- `harnessBridge.ts` - Harness health probes and capabilities
- `dialogBridge.ts` - Native dialogs
- `fileBridge.ts` - File system reads
- `gitBridge.ts` - Git status
- `browserBridge.ts` - In-app browser tabs and page actions
- `labsBridge.ts` - Which hidden sections this computer turned on
- `conversationBridge.ts` - A session's conversation on the machine host: a port to it, the person's folder answers, an MCP app's document address, a picture an answer embeds by its path, and where an empty conversation may start its work (`checkoutOptions`)

The website's demo runs the renderer against a hand-written stand-in for the
whole bridge (`apps/website/demo/mock.ts`, typed by `DemoBridge` to hold every
`window.*API` the app declares, less the few in `Unprovided` that the renderer
checks for before using). A new API, or a new member of one, must land there
too, or the site breaks: its Vercel build does not typecheck, so CI's
`pnpm --filter @consola/website typecheck` is what notices. It must land in
the renderer's browser tests' fake as well
(`apps/desktop/src/renderer/testing/fakeBridge.ts`): both are typed by
`Bridge` (`renderer/types/bridge.ts`), and both draw the in-app browser from
one stand-in (`renderer/testing/browserStandIn.ts`). Vercel builds
the site from the files `.vercelignore` uploads alone, so a workspace package
the renderer starts to bundle (or a file such a package's build reads) is
uploaded there too; CI's Website job builds the site from that upload
(`tools/vercel-upload.mjs`), so it fails until it is. Vercel deletes the files
`.vercelignore` leaves out but keeps their folders, and pnpm 12 refuses a
frozen install while a workspace folder has no `package.json`, so Vercel's
install first removes those folders (`tools/vercel-prune.mjs`). CI's copy of
the upload keeps the folders as Vercel does, and runs vercel.json's own
commands.

The demo has no machine host, so its conversation sessions draw recorded
threads. Its Vite config (`demoConversations`) resolves every import of the
renderer's `services/sessionConversation.ts` to a stand-in
(`apps/website/demo/conversation/`) that hands the renderer's own pane a
projection held in the page's memory: no port, no socket, no client
connection. Its rows hold no output and no change, as a host's do, and an
opened row reads them from that record (`itemSourceOf`). A message is answered
with a line saying no agent runs there, and an approval's answer finishes its
turn. No demo thread carries an MCP app, so the stand-in serves no app document and runs no app command. The stand-in is
typed by the live module, so a change to what that module exports breaks the
website's typecheck or build, and a bundle that holds the pane with no import
replaced fails. The build also fails on any page that holds an agent SDK, a
Node module or the client's connection (`refuseModules`).

## Labs Hide What Has Not Shipped

A lab is a section that shows only on a computer that turns it on, in
`~/.consola/labs.json` (`{ "automations": true }`). There are no remote
flags, so a fresh install, with no file, shows none (`shared/labs.ts`). Main
reads the file once per launch (`labs()`: restart after editing it) and hands
it to each window as a launch argument (`--consola-labs`, read through
`labsBridge`), so a hidden section never paints for a frame. A test run never
reads the person's file: every lab is on, unless `CONSOLA_E2E_LABS` gives the
file's JSON. The website's demo has every lab off.

Automations is the one lab. Hidden, the runner still starts in main, so run
history, recovery and the checkouts runs hold stay right. Everything that
leads to it goes:

- the sidebar item and the dashboard (`openAutomations`, and the remembered
  view through `resolveRememberedView`)
- the snapshots: `automationsStore` reads none, so there are no run rows,
  Inbox gate marks or Secrets
- Settings › Secrets (`sectionShown`)
- its notifications
- every agent tool that is part of it (`partOfAutomations`), and every
  destructive tool, whose approval waits in its dashboard (`offeredWithLabs`)

A new surface of a lab checks it, and a new destructive tool is held back
with it.

## IPC Channels

All channel names are defined in `src/shared/constants.ts`. Key patterns:
- `terminal:*` - Session terminal lifecycle and events
- `shell:*` - A session's shells, one per Terminal tab: attach, input, resize, what runs in one (`shell:processes`), and ending it as its tab closes (`shell:close`)
- `attention:*` - Derived attention, settle, snooze and wake (batches are one write, one memento)
- `usage-limits:*` - Which sessions stopped on a usage limit, pushed whole
- `harness:*` - Harness health probes and capabilities, dispatched by driver
- `file:*` - File operations
- `git:*` - Git status and commit message generation
- `dialog:*` - Native dialogs
- `app:*` - The machine Consola runs on: its name (`app:get-computer-name`), read once per run
- `open-in:*` - "Open in" a session's folder: the apps main found (`open-in:list`), and opening one (`open-in:open`), which main checks first
- `worktree-cleanup:*` - Cleanup preview (with what no session uses, when the person asks), "Clean up now" (with the orphans the person confirmed), history, and a deleted session's outcome
- `browser:*` - In-app browser tabs, page actions and snapshots; every id is checked against the sender's workspace
- `secrets:*` - A workspace's secret names and bindings (never a value); bind and unbind
- `automations:check-server` - Check server: start a factory server once, on a person's press, and list its tools
- `conversation:*` - A port to a session's conversation on the machine host, which main builds from its own records, the person's answer to a folder question, a picture an answer embeds by its path (`conversation:read-image`), where an MCP app's saved document is served for the window (`conversation:app-document-address`), where an empty conversation may start its work (`conversation:checkout-options`), and the CLI's own sign-in for a session's harness (`conversation:sign-in`, by the session and its failed run)

Every terminal message carries `instanceId`; there is one terminal per session.

## Build Outputs

- Main: `dist/main/main/index.js`
- Preload: `dist/preload/preload/preload.js`
- Renderer: `dist/renderer/`, built through `browserBundleGuard` (no closed-source agent SDK, no
  harness's Node side, its lazy chunks included; `tools/closed-source-sdks.mjs`), which
  `pnpm --filter consola run check:browser-bundle` reads again for the SDKs' names and code
- Machine host (the packaged app only): `Contents/Resources/machine-host/`, outside the
  asar archive, holding `@consola/host`'s machine host bundle (`consola-machine-host.mjs`,
  `claude-history-worker.mjs`) and, as real files in `node_modules/`, the packages it loads from
  beside it (the Claude Agent SDK's JavaScript, `@ff-labs/fff-node`, `ffi-rs` and their native
  builds for the app's architecture). `pnpm run package` builds the bundle
  (`build:machine-host`), and electron-builder's `beforePack` stages it once per architecture into
  `prod-resources/machine-host/<arch>/` (`scripts/machine-host-pack.mjs`, over
  `packages/host/scripts/stage-machine.ts`, which takes each package from the workspace's own
  install and downloads nothing), which `extraResources` copies in. A stage for an architecture
  whose native builds the install lacks stops, naming the install that adds them: the release
  workflow installs both Macs' (`pnpm install --frozen-lockfile --cpu=arm64,x64`). It fails
  closed: an optional package neither installed nor in the lockfile stops it too, unless the
  lockfile's overrides drop it with `'-'`. `afterPack` fails the build on Claude Code anywhere in
  the app, the asar archive included (any `@anthropic-ai/claude-agent-sdk-<platform>` or
  `@anthropic-ai/claude-code`, by folder or by a `package.json`'s `name`, and a `cli.js` in the
  SDK's folder); on a closed-source SDK anywhere but the machine host's `node_modules` (in the
  archive, nested in another package, or under another name); on a machine host that is
  not there whole, which means every package the stage
  plans for the architecture (`planMachineStage`), the native builds among them; and on a native
  build in it for another architecture (each Mach-O's header, and any ELF). In development,
  `pnpm run dev` lays out the same stage in `dev-resources/machine-host/` (`stage:machine-host`,
  gitignored), which main starts from ("Conversations Run on the Machine Host").
