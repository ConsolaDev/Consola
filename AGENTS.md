# AGENTS.md

This file guides coding agents (Claude Code, Codex and the other CLIs Consola drives) working with code in this repository. `CLAUDE.md` imports it with `@AGENTS.md`, so Claude Code reads it too.

## What is Consola?

Consola is an Electron desktop application that provides a structured AI-assisted development workflow around the Claude Code CLI. It features a multi-workspace tabbed interface where each session runs `claude` in an embedded terminal, alongside file exploration with git status integration and a git review panel.

**The CLI owns the conversation.** Consola does not reimplement chat, tool rendering, permissions, or history — it spawns `claude` in a PTY and renders it with xterm.js, so improvements to Claude Code arrive without any work here. Consola's job is the surrounding workspace: sessions, files, git, and layout.

## Build & Development Commands

```bash
pnpm run dev              # Full dev environment (Vite HMR + tsc --watch + Electron auto-restart)
pnpm run dev:cloud        # Consola Cloud: the API (3100) and the web app (5175)
pnpm run dev:cloud:all    # All of it locally: API, web, session gateway, relay, runner and hooks tunnel (tools/dev-cloud.mjs)
pnpm run build            # Production build (all processes)
pnpm start                # Run production build
pnpm run test:e2e         # Run Playwright E2E tests
pnpm test                 # Every package's tests via Turborepo (the website's Playwright suite included)
pnpm --filter @consola/automation-engine test   # Just the engine's tests
pnpm run lint             # Biome, then Oxlint (lint:oxlint), as CI's lint job runs them
```

Linting is two tools, and each check runs in one of them. Biome formats,
lints CSS and owns accessibility (`biome.jsonc`). Oxlint owns JavaScript and
TypeScript linting with Cloudflare's preset (`@cloudflare/oxlint-config`, in
`oxlint.config.mts`), whose type-aware rules read the real types through
`tsrs`. Where both have a rule, Biome's is off when its own rule sources call
Oxlint's the same rule and Oxlint runs it as an error everywhere Biome lints;
Biome keeps the rest, including those Oxlint leaves to TypeScript in `.ts`
files, and Oxlint leaves accessibility to Biome. Those rules read the workspace packages' types from their `dist/`, so
`lint:oxlint` builds the packages first: run bare `oxlint` without them and
every import from one is `any`, which the `no-unsafe-*` rules then report. A
rule of the preset that stays off says why beside it in the config, and a
rule turned off for one line names itself and its reason
(`// oxlint-disable-next-line <rule> -- <why>`): an unused disable fails the
check. A rule that is right here but has a backlog warns (the Rules of React,
unsafe type assertions, non-null assertions in the desktop and the engine,
nkzw's quality rules), each with a Linear issue to clear it; CI runs Oxlint with `--quiet`, as it
runs Biome at error level, so warnings show in the editor.

Individual builds:
```bash
pnpm run build:main       # Main process only
pnpm run build:preload    # Preload script only
pnpm run build:renderer   # Renderer (Vite) only
```

Only the renderer hot-reloads. `src/main`, `src/preload` and the packages main
loads (`packages/factory-spec`, `packages/automation-engine`) are compiled and
loaded once per launch, and so is main's conversation follower, one bundle of
`@consola/conversation-client` that `dev:follower` rebuilds as it or the
client changes; so `scripts/dev-electron.cjs` restarts Electron when
their output changes — otherwise a new UI ends up talking to a main process
built hours earlier, and the mismatch reads as a renderer bug. It restarts only
when the code the app loads actually changes: compiled tests (`*.test.js`) and
rebuilds that emit identical output (`pnpm build`, which `test:e2e` runs first)
leave the running app alone, because every restart pulls its window to the
front. E2E runs themselves are already hidden and unfocusable
(`src/main/test-mode.ts`); set `CONSOLA_E2E_HEADED=1` to watch them. They run
as many apps side by side as half the cores, or `CONSOLA_E2E_WORKERS`.

No desktop unit test can find or start your own agent CLI: vitest's
`setupFiles` (`src/main/drivers/realCliIsolation.setup.ts`, which needs
`pool: 'forks'`) gives each test process an empty home and config dirs, a
plain login shell and a PATH without `claude`, `codex` or `agy`. Where one is
installed in `/opt/homebrew/bin` or `/usr/local/bin`, or sits on the login
shell's PATH (`/etc/paths`, `/etc/paths.d`, `/etc/profile`), no home or PATH
hides it, so the suite refuses to run and names the file to move.

Before writing or moving a desktop test, read `apps/desktop/AGENTS.md`
("Testing"): which layer a test belongs in, and how the renderer's browser
tests (`*.browser.test.tsx`, in Chromium over a fake bridge) run.

All commands above run from the repository root. The pnpm workspace contains
`apps/desktop` (`consola`), `apps/website` (`@consola/website`),
`apps/cloud-api` (`@consola/cloud-api`), `apps/cloud-web`
(`@consola/cloud-web`), `apps/session-gateway` (`@consola/session-gateway`,
AGPL, between the browser and every cloud session's host), `apps/relay`
(`@consola/relay`, AGPL, between cloud sessions and the MCP servers their
factories connect), `apps/runner` (`@consola/runner`, AGPL, a runner of the
shared pool, which starts every cloud session's sandbox),
`packages/factory-spec` (`@consola/factory-spec`,
MIT), `packages/automation-engine` (`@consola/automation-engine`),
`packages/sandbox` (`@consola/sandbox`), `packages/runner-protocol`
(`@consola/runner-protocol`, MIT), `packages/logging` (`@consola/logging`,
how the cloud services log and trace), `packages/conversation`
(`@consola/conversation`, MIT, a conversation's wire, forked out of t3's
copy), `packages/conversation-client` (`@consola/conversation-client`, MIT, a
conversation's headless client, forked out of t3's `client-runtime`),
`packages/conversation-ui` (`@consola/conversation-ui`, AGPL, a conversation's
view in Consola's look, drawn from what that client follows),
`packages/harness-core` (`@consola/harness-core`, MIT, what every
harness builds on, forked out of t3's copy), `packages/harness-opencode` and
`packages/harness-pi` (`@consola/harness-opencode` and `@consola/harness-pi`,
MIT, OpenCode's and Pi's harnesses, forked out of t3's copy),
`packages/harness-muse` and `packages/harness-cursor` (`@consola/harness-muse`
and `@consola/harness-cursor`, MIT, Muse Code's and Cursor's harnesses, forked
out of t3's copy), `packages/harness-testing`
(`@consola/harness-testing`, MIT, what harness tests run against, forked out of
t3's copy, for tests only), `packages/harness-acp` (`@consola/harness-acp`, MIT,
the shared adapter the ACP harnesses are built on, forked out of t3's copy),
`packages/harness-grok`, `packages/harness-kiro`, `packages/harness-fx` and
`packages/harness-acp-registry` (`@consola/harness-grok` and the rest, MIT, the
ACP harnesses on it, forked out of t3's copy),
`packages/harness-antigravity` (`@consola/harness-antigravity`, MIT,
Antigravity's harness on `harness-acp`, out of t3's lifted server; no host
registers it yet),
`packages/harness-codex` (`@consola/harness-codex`, MIT, the Codex harness,
forked out of t3's lifted server),
`packages/harness-claude` (`@consola/harness-claude`, MIT, Claude as a harness,
forked out of t3's lifted server), `packages/orchestration`
(`@consola/orchestration`, MIT, t3's orchestration, what was left of its lifted
server, naming no harness),
`packages/host` (`@consola/host`, AGPL), `packages/cloud-session-e2e`
(`@consola/cloud-session-e2e`, a cloud session end to end: the built cloud
app, the session gateway, the runner on local sandboxes and
`conversation-client`, with no credential), and the two protocol clients
forked out of t3code (`packages/acp-protocol`, `@consola/acp-protocol`, and
`packages/codex-protocol`, `@consola/codex-protocol`, both MIT). Every package
named "forked out of t3" began as t3code's code ("The packages forked out of
t3code", below). Turborepo orchestrates builds, tests, and typechecking.
Paths below beginning with `src/`, `scripts/`, or `dist/` are relative to
`apps/desktop`. Use `pnpm --filter consola exec <tool>` for app-specific
tools.

Tooling runs on one exact Node version, named in three places that move
together: `engines.node` (which Vercel reads), CI's setup
(`.github/actions/setup/action.yml`) and the release build. Pin
an exact version, never a range: Vercel resolves a range to the newest major
it offers, so a range can move the website onto a new Node unannounced.
Node 26 ships without corepack, so `vercel.json`
runs pnpm through `npx pnpm@<version>`: keep that version equal to
`packageManager`. Electron bundles its own Node, so none of this changes the
app's runtime.

`.env` files are gitignored, so a new git worktree has none, and an app that
needs one (`apps/cloud-api/.env`, say) will not start there. `pnpm install`
fixes that: its `postinstall` (`tools/link-worktree-env.mjs`) links every
`.env` and `.env.*` the main checkout has, at the root or in a package's
folder, into the worktree, as symbolic links to the main checkout's files. It
never replaces a file that is there, links only what git ignores, and does
nothing in the main checkout, in a plain clone (CI) or outside git. Run it by
hand with `pnpm link-env`. A relative `pglite:` `DATABASE_URL` then gives each
worktree a database of its own.

### CI

CI (`.github/workflows/ci.yml`) runs a pull request's checks only where its
change can fail them. `.github/scripts/ci-scope.mjs` asks Turborepo which
packages the change affects (`turbo ls --affected`: the changed packages and
every package that depends on them), and each job runs for those alone, so
a change to one cloud app never starts the desktop's macOS job. A new
workspace package gets its own job without the workflow naming it. A
package's job runs its typecheck, tests and build, and its `generate:check`
when it has one (the protocol clients, whose code is checked against the
release it is generated from, over the network, with the run's token), and
first installs Chromium when its package
has a `setup:browser` script (`@consola/conversation-ui`'s browser tests;
the desktop's job does the same for the renderer's, its browser folder
cached), and after its build runs its `check:browser-bundle` when it has one
(cloud-web's: no closed-source agent SDK in what the build wrote; the
desktop's and the website's jobs run theirs too).
The script also holds four rules the package graph cannot see:

- A change to the desktop checks the website too, because the site's demo
  imports the desktop's renderer by path, not as a dependency.
- A change to where the closed-source agent SDKs may go
  (`tools/closed-source-sdks.mjs`, in no package) checks every package that
  reads it: cloud-web, the desktop, the website and
  `@consola/conversation-ui`, whose builds run its guard.
  `ci-scope.test.mjs` fails when another package reads it.
- A change to CI itself, the root `package.json`, `pnpm-workspace.yaml`,
  `turbo.json`, `tsconfig.base.json` or `patches/` checks everything.
- A push to main checks everything.

The desktop's tests run the machine host's source (`src/main/machineHost/`:
its open-request reader, its replay host, `conversation-client` over a
relayed port), so the desktop lists `@consola/host`,
`@consola/conversation-client` and `@consola/conversation` as
devDependencies, and depends on `@consola/runner-protocol`. Turborepo counts
those: a change to the host, any harness it registers, `harness-core`, the
orchestration, `conversation` or `runner-protocol` runs the desktop's macOS
job and the website, which follows the desktop.

`CI`, the workflow's last job, is the one status check the main branch's
ruleset requires. It passes when every job it waits on passed or was
skipped. CodeQL (`codeql.yml`) and a dependency review run on every
pull request, and the lint job checks every installed dependency's licence
(`.github/scripts/check-licenses.mjs`), that no package lists one made for
tests (`@consola/harness-testing`) outside `devDependencies`
(`.github/scripts/check-test-only-packages.mjs`), and that each closed-source
agent SDK is a dependency of its own harness alone
(`.github/scripts/check-closed-source-sdks.mjs`). Its tests of the
repository's scripts include `tools/closed-source-sdks.test.mjs`, which
builds fixtures through each browser app's own Vite config.

The desktop's Playwright E2E suite runs in a workflow of its own
(`.github/workflows/desktop-e2e.yml`), because it holds macOS runners for
many minutes: on every push to main, by hand, and on a pull request only
while it carries the `e2e` label. Adding the label starts a run, and every
push after it another; a pull request without it starts no macOS runner,
and adding any other label starts or cancels nothing. A newer run on the
same pull request, or on main, cancels the one before it. It does not block
a merge: `CI` does not wait on it, because main has known failures.

It runs on four shards with two workers each. Playwright splits shards by
test count but keeps a file's tests together unless they may run in
parallel, so `fullyParallel` is on: every test is its own unit, and the
shards hold about as many tests each. The workflow sets the workers
(`CONSOLA_E2E_WORKERS`), since Playwright's default, half the cores, is one
on the runner's three. So two apps run side by side, and no test may share
anything with another: each launches its own app on a profile of its own,
and `launchElectron` gives that profile its own worktree and factory
folders unless the spec names others. A describe whose tests share one app
(launched in `beforeAll`) keeps them in one worker with
`test.describe.configure({ mode: 'default' })`, or `'serial'` when each
test builds on the one before.

## Architecture Overview

### Three-Process Structure

```
src/main/           → Electron main process (Node.js, CommonJS output)
src/preload/        → Context bridge (exposes APIs to renderer)
src/renderer/       → React frontend (Vite, ESM)
src/shared/         → Shared types and IPC channel constants
```

### The Automation Engine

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

### Sandboxes

`packages/sandbox` (`@consola/sandbox`, AGPL-3.0-only) is the one interface
every runner uses to start and drive sandboxes: create one from a template,
with a lifetime, run a command and stream its output, read and write files,
expose a port (never one the provider's own services hold, `reservedPorts`:
E2B's daemon on 49983), stop it, and reach it again by its id from another
process.
E2B is the first provider behind it (`@consola/sandbox/e2b`, an entry point
of its own), invisible to users. Code holds `Sandboxes` from
`sandboxesFrom(provider)`, which checks every request before a provider sees
it, and checks a capability (`pausing`, `snapshots`, `keepAlive`) by its
member, never by which provider it has. A sandbox's lifetime is a hard
maximum and the only thing that stops one whose runner died, unless another
runner takes it over (it can renew it and stop it), so long work renews it
(`keepAlive`) rather than setting a long one. Its core does no
I/O, which its `boundary.test.ts` proves; every provider passes its contract
(`src/contract.test.ts`, against real E2B when `E2B_API_KEY` is set in
`packages/sandbox/.env`), and its in-memory `FakeProvider` is what other
packages' tests use. Before changing it, or adding a provider, read
`packages/sandbox/AGENTS.md`.

### Main Process Key Files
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

### Renderer Organization
- `components/` - React components with co-located `styles.css`
- `stores/` - Zustand stores (agentStore, workspaceStore, navigationStore, etc.)
- `services/` - Bridge services for Electron API access
- `hooks/` - Custom React hooks

### Consola Cloud

`apps/cloud-api` (`@consola/cloud-api`, Hono, Better Auth, Drizzle on PGlite
or Postgres) and `apps/cloud-web` (`@consola/cloud-web`, Vite and React) are
the company layer: sign-in (Google, GitHub or an emailed code), the workspaces people make, belong to
several of and switch between, and what a workspace holds (its teams,
factories, runs, GitHub connection and cloud sessions with their records). The API is one app
with one database and one migration chain. Every workspace keeps its region
(`eu` or `us`) on its record, and every new workspace takes the deployment's
(`REGION`, `eu` when unset); no route moves one.

The app has two parts, each with its own domain, application and adapters
layers: `src/accounts/` (people, sign-in, sessions, workspaces and who is in
them) and `src/company/` (what a workspace holds, GitHub included).
`src/shared/` holds the regions and the workspace roles, which both use.
Only the composition ring (`src/*.ts`, with `src/persistence/`, which opens
the one database, and the HTTP suites' `src/testing/`) imports both parts:
`company` never imports `accounts` or Better Auth, and `accounts` never
imports `company` (`src/boundary.test.ts`). The seam is there so that a later split stays a
data move, not a rewrite, and two rules keep it so, each a failing test
(`src/rules.test.ts`, with the boundary test):

- **Every company table carries its workspace id**, a not-null
  `workspace_id`, but one: `pool_runner`, a runner of the shared pool, which
  serves every workspace (`WORKSPACE_FREE_TABLES`, with its reason, exempt
  from this rule alone). The accounts tables have none either, each named in
  the test with its reason: `user`, `account`, `session`, `verification`,
  `organization` (the workspace registry, whose id is the workspace id),
  `member` and `invitation`.
- **Company data refers to people only by id.** No company table has a
  foreign key into an accounts table, no company column holds an email or a
  person's name, and no company file imports accounts' files or Better Auth,
  or declares or names an accounts table itself (a `pgTable('member', …)`, a
  `"user"` in its SQL), which the one database client would otherwise allow.
  A name reaches a page only through accounts' own
  `GET /api/me/workspace/members`.

A company route takes who is asking from Better Auth's session cookie, and
the person's role from a live read of `member` on every request, through a
port `company` declares and `accounts` implements (`MembershipReader`). The
workspace is the session's active one, never the request's. Every company
request also carries `x-consola-workspace`, the workspace the page shows,
only as a guard: a page whose session another tab switched is refused (409
`workspace_switched`) instead of acting in the other workspace. Company
changes are authorised by the cookie, so they sit behind the origin check
(403 `bad_origin`) like accounts' changes; only Better Auth's own routes
(`/api/auth/`), which check their own origins, and GitHub's webhooks are
outside it. Two callers are no person. GitHub's webhooks
(`POST /api/github/webhooks`) are signed with `GITHUB_WEBHOOK_SECRET`. A
runner is admitted, for the POC until runners are enrolled, by a shared secret
(`RUNNER_SECRET`, and `RUNNER_SECRET_PREVIOUS` while it is rotated out),
compared in constant time, that admits a runner and no person, on the shared
pool's runner routes (`/api/runner/…`), which every runner calls for every
workspace. The app signs each session's pass with a key of its own
(`PASS_PRIVATE_KEY`), and only `company/adapters/token` imports `jose`.
Slack is a third (CON-144): each factory has a Slack app of its own. Slack's
redirect after "Add to Slack" (`GET /api/slack/oauth/callback`) needs no
cookie, since its state is signed for the workspace, the factory and the
person, and Slack's events (`POST /api/slack/events/{factoryId}`) are signed
with the app's signing secret and sit outside the origin check. The secrets
the app keeps for a connection (a Slack app's client and signing secrets and
bot token, an MCP connection's API key and a workspace's model keys) are
sealed with AES-256-GCM under `CONNECTION_SECRETS_KEY`, by
`company/adapters/sealing` alone; without the key Slack, MCP connections and
Settings › Model keys (which cannot save a key) are off, and rotating it makes
every MCP connection read `needs_reconnect` and every model key read
`needs_entering` until its key is entered again.
`SLACK_PUBLIC_URL` (a tunnel in development) is where Slack reaches the API,
else `PUBLIC_URL`.

The browser reaches a cloud session's host only through the session gateway
(`apps/session-gateway`, its own `AGENTS.md`), a small service deployed apart
from the API, so an API deploy never drops an open chat. Each running session
is reached at an address of its own (`SESSION_GATEWAY_URL`,
`<id>-<tag>.sessions.<domain>`, the tag the API's signature of the id), and
session sandboxes are made locked: every port needs the sandbox provider's
credential (E2B's traffic token), which `@consola/sandbox` hands out with an
exposed port, the runner reports with the host's address (`hostHeaders`), and
the API keeps sealed under `SESSION_SECRETS_KEY` (one of the runner's
settings), adding it to its own calls to a host (a follow-up). The gateway is
a fourth caller that is no person: it presents `GATEWAY_SECRET` to the API's
gateway routes (`GET /api/gateway/sessions/{sessionId}/route`, a running
session's host and its headers; `POST /api/gateway/sockets/check`, which
sockets may stay open, answered from `member` live;
`GET /api/gateway/sessions/{sessionId}/app-documents/{attachmentId}`, an ended
session's saved MCP app document, the copy the runner carried out with its
record, for the person a grant names, answered only while they still see the
session, from `member` live; `GET /api/gateway/sessions/{sessionId}/links/{port}`,
a sandbox link's address and headers, for a person who may open it now, below),
checks every request's
pass itself, offline, with the public half of the pass key, forwards the
bytes with the sandbox's headers added, and closes within seconds a socket
whose session ended or whose person lost access. It also serves those saved
documents (42.45, CON-213), each session's on an origin of its own
(`APP_DOCUMENTS_URL`, `<id>-<tag>.apps.<domain>`), never the session's address
or the web app's: a page asks the API for a document's address
(`POST /api/cloud-sessions/{sessionId}/app-documents/{attachmentId}/address`),
which carries a grant of a minute for that person and that document, signed
with the pass key under a `typ` and `aud` of its own (`runner-protocol`'s
`appDocumentGrantClaims`), since a frame loads by address alone; the gateway
checks the grant offline, the document against its hash, and answers it with
`mcpAppDocumentResponse` (the tool's stored policy, framed by `WEB_URL`, the
web app's origin, alone). Its core uses web-standard
`Request`, `Response` and WebCrypto alone (its `boundary.test.ts`), so it can
move to a Cloudflare Worker; it imports no workspace package but
`@consola/runner-protocol`, in its `application` alone
`@consola/conversation/mcpApp` (one pure module), and in its Node adapters and
composition ring alone `@consola/logging`. With no gateway configured, a pass names the
sandbox's own address, which no browser can reach. A pass says which it names
(`via`: `gateway` or `host`), and the web app takes the gateway's at its word:
an address the pass says is the gateway's that does not name the session is
refused before the pass is sent.

A cloud session's agent can ask for a link to a server it runs in its sandbox
(a dev server, a preview) with Consola's `consola_sandbox_link` tool (42.49,
CON-217; `runner-protocol`'s "Sandbox links"). The tool takes a port and
nothing else, and only a session a person started on the session host offers
it (not an agent run, not the machine host, whose servers are on the person's
own loopback). The host prints a `sandbox-link` line, the runner exposes the
port and reports its address and credential, and the API keeps the link
(`cloud_session_link`, the credential sealed under `SESSION_SECRETS_KEY`) for
the session's person. The conversation shows a card of Consola's own in the
tool's row (`conversation-ui`'s "Sandbox links"), never an MCP app frame: a
live session draws none, and the card's facts (the link, who may open it, when
it ends) and its choice to share it with the workspace come from the API and
the person, never from the sandbox. A link is the gateway's, on an origin of
its own (`SANDBOX_LINKS_URL`, `<session id>-<port>.links.<domain>`, which in
production must be a site of its own, never one with the web app or the API,
since a link's page is the agent's and can set cookies for its parent
domain), neither the web app's, a session's address nor an app origin; it
takes a request only from its own page, a top-level visit or a link of the
same session, since every link is one site with every other. A person's first
visit carries a minute's grant the API signs (`POST
/api/cloud-sessions/{sessionId}/links/{port}/address`, a `typ` and `aud` of
its own), used once, which the gateway trades for an HttpOnly cookie of its
own; every request after asks the API, cached for seconds, whether that
person may still open it (the session's person, or anyone in its workspace
once that person shared it, and nobody once the session ends), an answer
still streaming ending once they may not, and the sandbox's credential is
added there, never handed to the browser. Only the person shares wider, on the
card (`PUT …/links/{port}/scope`, behind the origin check); no agent can.
WebSockets through a link are not served yet (CON-261).

A cloud run's agents reach the MCP servers their factory connects only
through the relay (`apps/relay`, its own `AGENTS.md`), the gateway's mirror:
a small service deployed apart from the API that carries a sandbox out to the
servers an admin chose, so a connection's credential never enters a sandbox.
It holds no database and no keys: it asks the API's relay routes
(`POST /api/relay/resolve`, `POST /api/relay/calls`, with `RELAY_SECRET`)
what a run's token reaches, and every connection it makes goes through one
guard (`adapters/net/guardedFetch.ts`: https only, public addresses only,
the address checked the address connected, no redirect, a size and a time).
An MCP app goes through it as its agent does: it reads only the `ui://`
document of a tool the run was given, from that tool's server, holds the
app's calls to the run's grant, and refuses a tool only an app may call
(`apps/relay/AGENTS.md`, "MCP apps"). It imports no workspace package but
`@consola/logging`, in its adapters and composition ring alone.

Nothing in `apps/desktop` depends on the cloud apps, and neither imports from
the desktop, the website, the other app or `packages/*`, with four
exceptions. `cloud-api`'s `company` part, and only it (with the ring's own
tests, which drive it as a runner would), imports
`packages/runner-protocol` (`@consola/runner-protocol`, MIT), what the app
and its runners say to each other: the shared pool's requests and answers,
the readers of a repository and a harness, the session pass's claims, the
lines a session host prints for its runner, a follow-up the app sends an
agent run's host, and the frame of an ended session's record, which the app
keeps without opening its items and serves back
(`GET /api/cloud-sessions/{sessionId}/record`), with the numbered batches,
acks and seal that copy it out of the sandbox. The
protocol does no I/O, so any layer of `company` may import it; before
changing it, read `packages/runner-protocol/AGENTS.md`. No file of the app
imports a conversation package (`@consola/conversation`, `harness-*`…: its
`boundary.test.ts`), so a new kind of item needs no deploy of it. `company` also imports
`packages/factory-spec` (`@consola/factory-spec`), the factory files' schema
every runner shares, to check the factory files it stores; it does no I/O
either, so any layer of `company` may import it. `cloud-web`'s `domain`
imports it too, and only there (its `boundary.test.ts`), so a factory's
definition page checks the files as the person edits them with the very rules
the API saves them by. It holds no Node builtin, so it loads in a browser
(its `sha256.test.ts`). Last, a running cloud session's chat: `cloud-web`'s
`ui` imports `packages/conversation-ui` (`@consola/conversation-ui`), the
conversation's view a run's page mounts, with its stylesheet, which
opens no connection; and its `services` import `packages/conversation-client`
(`@consola/conversation-client`, MIT) with the wire it speaks,
`packages/conversation` (`@consola/conversation`, MIT), which hold the
connection to the session's host (through the session gateway, with the
API's pass). Each only there, never in `domain` or a test, and `ui` never
the client or `effect`, so it opens no socket. Setup is in
`apps/cloud-api/README.md`. Before changing a cloud app,
read its own `AGENTS.md` (`apps/cloud-api/AGENTS.md`,
`apps/cloud-web/AGENTS.md`): it holds the layer rules and the dependency rule
that keeps them apart.

**Every HTTP API a cloud app serves has a contract, and every client calls
it through types generated from that contract.** This holds for every route,
in every cloud app, a new app included:

- The routes are declared in Zod with `@hono/zod-openapi`, in the
  `adapters/http` contract of the part that serves them
  (`src/accounts/adapters/http/contract.ts`,
  `src/company/adapters/http/contract.ts` and, for GitHub's,
  `gitHubContract.ts` beside it), with every status a route answers and its
  body (strict objects). Each part registers its routes with `app.openapi`,
  never `app.get`, `app.post` and the like, on the one app `compose.ts` hands
  it, and lists them in its routes list, which the app's `ROUTES` joins with
  the ring's one route, `GET /api/health` (`src/http/health.ts`).
- The app's `openapi.json` is generated from them (`openapi:generate`) and
  committed. `openapi.test.ts` fails while it is stale, and while the app
  serves a route the contract does not declare (`OUTSIDE_THE_CONTRACT` names
  the exceptions, such as Better Auth's own routes, each with its reason).
- The app's HTTP suites check every answer they read against the route's
  schema.
- A client's types are generated from that `openapi.json`, which it reads as
  a file and never imports (`cloud-web`'s `domain/apiContract.ts`, by
  `api:generate`), and it calls the API only through an `openapi-fetch`
  client typed by them (`createApi`): `cloud-web`'s boundary test refuses
  `fetch` in its services.
- The package graph cannot see a file read across apps, so
  `.github/scripts/ci-scope.mjs` checks the client with every change to the
  API (`cloud-api` → `cloud-web`, `cloud-api` → `session-gateway`,
  `cloud-api` → `relay` and `cloud-api` → `runner`, whose clients of the
  gateway's, the relay's and the runner's routes are typed the same way:
  `src/adapters/api/apiContract.ts`), and a new pair is added there.

`apps/cloud-api/AGENTS.md` ("The contract") holds the details and the
library's traps.

The browser talks only to the web app's origin. Vite proxies `/api` to the API,
so the session cookie is first-party and the API needs no CORS. Better Auth
owns sign-in and sessions, and its tables are generated
(`pnpm --filter @consola/cloud-api auth:generate`), never hand-edited.
Workspaces are Consola's own routes (`/api/workspaces`), with every route of
Better Auth's organisation plugin closed. A workspace is Better Auth's
`organization` row, whose id is the `workspace_id` a company table
carries, and a person is in it through `member`. A workspace is born whole:
its row, its owner's `member` row, its first team and the owner's place in
that team are written in one transaction.

`mayJoin` (`apps/cloud-api/src/accounts/domain/joinRule.ts`) is checked before an account
is created and before every new session. It is open for now (anyone with a
verified email address, whichever way they sign in), so this deployment is for local use only. The
later rule that limits it to the company lands in `mayJoin` and so gates every
sign-in (sessions already open when the rule changes are not ended this
round). The web app links to the source of the commit it runs (AGPL §13),
at the foot of Settings → General and of the sign-in page.

### Logging

The cloud services (cloud-api, the session gateway, the relay and the runner)
log through `packages/logging` (`@consola/logging`): one JSON line per event,
written by pino, on stdout (the runner's on stderr, since its stdout stays
empty). Each service makes one logger with `createLog` in
its composition ring, naming itself and, where it holds secrets, a function
that returns them (`secrets`, read for every line, so a set that changes, such
as the runner's session secrets, counts). Its cores keep their own `Log` port,
which that logger fills, and never import pino. A line carries its level
(`LOG_LEVEL`, `info` when unset), time, service and message, the request's id
inside `inRequest` (`requestIdFrom` keeps a caller's `x-request-id` when it is
a plain token, else makes one), and the active span's `trace_id` and
`span_id`. A failure's cause is logged as `err`: its class, the first line of
its message, its code and its stack's frames, and its chain of causes; never
its other properties or the rest of its message (an SDK's error can carry the
request it sent, headers and all, and a query's error the values it was
given).

No line names a secret, and two layers in the package hold that, each tested:
redact paths (`REDACT_PATHS`) replace credential keys (`authorization`,
`cookie`, `headers`, `token`, `secret`, `password`, `apiKey`, `pass`,
`grant`…) at the top level and one and two levels deep, and a scrub over each
written line replaces every `secrets` value (raw, URL-encoded and
JSON-escaped), a URL's query string, a credential query parameter on a bare
path, URL user info, a `Bearer` or `Basic` credential, and a credential of a
shape Consola handles, by its literal prefix, which no `secrets` need hold
(a JWT, GitHub's tokens, Anthropic's and OpenAI's keys, Slack's tokens and
E2B's keys: a runtime error can quote one before any logger holds it). So a
cause is never dropped for what it might hold. Pass ids, kinds and counts as fields, never a
header, a body, a token or a URL. A test reads what was logged with
`@consola/logging/testing`'s `memoryLog`, which runs the same redaction and
scrub.

Tracing is OpenTelemetry, loaded before the service with
`node --import @consola/logging/instrument` (each app's `start`, the runner's
`start` and its dev start in `tools/dev-runner.mjs`). It starts only when
`OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) is set
and `OTEL_SDK_DISABLED` is not `true`; otherwise it loads no SDK module. It
traces incoming and outgoing HTTP (`http`, and `undici`, which `fetch` runs
on; never `/healthz` or `/api/health`), exported over OTLP HTTP as
`OTEL_SERVICE_NAME`, else the package's name without `@consola/`. Every span is
scrubbed as it ends, before it is exported: no query string, URL user info,
header, parameter or `secrets` value, and no command line in its resource. A
service that stops with `process.exit` (the gateway, the relay, the runner)
awaits `flushTelemetry()` first, inside its forced-exit bound: `process.exit`
emits no `beforeExit`, so the last batch would be dropped, and the flush
takes 1.5 s at most. With `OTEL_LOG_LEVEL` set, the SDK's own diagnostics are
JSON lines on stderr (`<service>-tracing`), scrubbed of every value of
`OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_EXPORTER_OTLP_TRACES_HEADERS`, never
the console's unscrubbed lines on stdout.

### Agent teams (an experiment)

The cloud runs an experiment: a software factory led by one agent, which
deliberately breaks the north star's rule that the file decides the route. Since the
steps engine was dropped (2026-11-28) it is all the cloud runs: every run in its Runs
is an agent run, and the cloud keeps nothing of the steps engine's runs (no steps,
approvals or automation runs; the desktop's own steps engine is apart). A factory may
hold an agent team (`agents/<name>/agent.md`,
`automations/<name>/automation.md`, `skills/<name>/…`, factory-spec's
`parseAgentTeam`), whose automations hand a pull request's event to one agent, the
orchestrator, which dispatches the others and posts the result itself. The cloud app starts
each as an agent run, a cloud session no person started, and records it as a
request in Runs whose conversation is that session
(`apps/cloud-api/AGENTS.md`, "Agent runs"); the host runs every agent of it in
full access inside its sandbox (`packages/host/AGENTS.md`, "Agent runs"). A
mention of a factory's Slack bot, or a direct message to it, from a linked member
who can see the factory, starts its orchestrator the same way, as a request that
Consola answers in the Slack thread; the thread is then one conversation with
the bot, whose replies need no mention (`apps/cloud-api/AGENTS.md`, "Requests
from Slack"). A factory needs no repository: one whose `factory.yml` lists none (or
that has no `factory.yml`) has its request from Slack start in a sandbox whose
working folder is empty and that holds no git token, so its agents can push
nowhere (`session.start` leaves `repository` out; `apps/runner/AGENTS.md`,
"A session with no repository"). A person's New session from a factory in the web
app starts its orchestrator too, a request only they see (`apps/cloud-api/AGENTS.md`,
"Requests from the web"). Known gap: the sandbox holds the session's git
token (narrowed to its one repository, with write to its contents and pull
requests, and to its workflows where the installation accepted that, for an
hour and renewed while it runs) and loads the pull
request's own `.claude` settings, whoever opened it, so a runner serves agent
runs only on repositories whose contributors are trusted.

### The packages forked out of t3code

Consola's agent packages began as t3code's code (MIT). Project 42 ("The t3
fork: Consola's own agent packages") forked each one Consola uses out of a copy
of t3 (the last at t3's `c1bc3845`, 2026-11-28) into `packages/<name>` under
`@consola/<name>`, and 42.56 (CON-224) removed the copy. The forks are
Consola's code: edit them as any other. Each stays MIT, with t3's notice in its
`LICENSE` (below, "Licensing"). Nothing syncs with t3 any more. t3 stays
readable MIT code, and a fix there can still be copied by hand, with
attribution, when it is worth it.

The forks, each MIT with t3's `LICENSE`, and each held to its imports by its
`boundary.test.ts`:

- `packages/conversation` (`@consola/conversation`, 42.2): the thread's wire
  out of t3's `contracts` and `shared`: its ids, items, commands, stream items,
  the thread's RPC methods (`WsThreadRpcGroup`, which t3's `WsRpcGroup`, the
  orchestration's now, merges) and MCP apps' shapes and checks. It imports only
  the modules of `effect` it lists and `@consola/runner-protocol`, and does no
  I/O. Consola's own beside it: the envelope of an ended session's record
  (42.4, `@consola/conversation/conversationRecord`), its events around a
  frame that is `runner-protocol`'s, so the runner and cloud-api keep a record
  without opening an item; and the reducer clients apply to what the wire
  sends, with the stream's fold over it
  (`@consola/conversation/orchestrationV2Projection`, moved out of
  `conversation-client` in 42.55, CON-223, so the orchestration's and the
  host's tests fold as the client does). Everything that speaks the wire
  imports it.
- `packages/harness-core` (`@consola/harness-core`, 42.3): what every harness
  builds on. t3's `provider-core` (the adapter and driver contracts, the
  host's port, snapshots, maintenance, text generation), the harness parts of
  `contracts` (the provider and instance shapes, each harness's settings and
  their forms, model selection, usage limits) and every helper of `shared`
  that more than one harness imports, or a harness and the orchestration
  (`model`, `toolOutput`, `AgentScope`, `HostProcess`, `shell`, …). Its
  contract side (the root, `client` and `shared/`) does no I/O and loads in a
  browser; its `server/` side is Node code, which every browser build refuses
  (`browserBundleGuard`, `tools/closed-source-sdks.mjs`). It imports no
  workspace package but `@consola/conversation`. A harness reads the host's
  settings through `ProviderHostSettings`, the ten fields of t3's
  `ServerSettings` it needs, and reaches the host only through its port
  (`ProviderHost`: its folders, settings, attachments, an MCP app's save,
  agent tracking).
- `packages/harness-testing` (`@consola/harness-testing`, 42.6): what harness
  tests run against. t3's `provider-testing` (replays of recorded
  transcripts, their gates and checkout, fake CLIs, a provider host for tests)
  and the fixture helpers a harness's tests take from it (`gitRepositoryEnv`,
  `symlinks`). It imports no workspace package but `harness-core` and
  `conversation`. It is for tests only: no package lists it outside
  `devDependencies`, by name, alias or path
  (`.github/scripts/check-test-only-packages.mjs`, in CI's `lint` job).
- `packages/harness-acp` (`@consola/harness-acp`, 42.7): the shared adapter
  the Agent Client Protocol harnesses are built on. t3's `provider-acp` (the
  ACP session runtime, the adapter over harness-core's contract, the client's
  file, terminal and permission policy, the MCP-over-ACP bridge). It imports
  no workspace package but `harness-core`, `conversation` and `acp-protocol`.
- `packages/harness-grok`, `harness-kiro`, `harness-fx` and
  `harness-acp-registry` (42.8): the four harnesses on `harness-acp`, t3's
  `provider-grok` (`grok agent stdio`), `provider-kiro` (`kiro-cli acp`),
  `provider-fx` (`fx acp`) and `provider-acp-registry` (any agent in the ACP
  registry: Claude ACP, Copilot, Devin, Droid, Kimi and others). Each imports
  no workspace package but `harness-core`, `conversation`, `acp-protocol` and
  `harness-acp`. The host registers the ACP registry alone of them.
- `packages/harness-opencode` and `harness-pi` (42.9): t3's
  `provider-opencode` (over OpenCode's SDKs; its OpenCode Go read stays behind
  t3's usage access, which the host refuses every harness) and `provider-pi`
  (RPC over stdio with `pi --mode rpc`, no SDK). Each imports no workspace
  package but `harness-core` and `conversation`.
- `packages/harness-muse` and `harness-cursor` (42.10): t3's `provider-muse`
  over the Muse SDK (MIT), and `provider-cursor` over the Cursor SDK, which is
  closed source: an ordinary npm dependency, which only Cursor's
  `server/sdk.ts` loads, at run time ("Licensing"). Each imports no workspace
  package but `harness-core` and `conversation`, and `harness-testing` in its
  tests. The host registers neither, and nothing it bundles reaches them: its
  bundle refuses `@consola/harness-cursor` and holds no Cursor SDK
  (`packages/host/AGENTS.md`).
- `packages/harness-claude` (`@consola/harness-claude`, 42.11): Claude as a
  harness, t3's Claude adapter and driver over the Claude Agent SDK, pulled out
  of t3's server, its reach into the server turned into `harness-core`'s port
  and helpers, with a replay kit (`testing`). It imports no workspace package
  but `harness-core` and `conversation`, and no file of the orchestration; the
  orchestrator's replay scenarios stay with the orchestration, over its
  `testing` kit. The SDK is an ordinary dependency of it: the session host's
  bundle holds its JavaScript and the desktop installer carries it beside the
  machine host's (42.34), never its native executables, and no browser bundle
  holds it.
- `packages/harness-codex` (`@consola/harness-codex`, 42.12): Codex's driver
  and adapter, which drive `codex app-server` over `codex-protocol`, with what
  only Codex uses (its home layouts, managed ChatGPT sign-in and token
  listener, installation service, usage, text generation), out of t3's server.
  Where it reached the server it reads harness-core's ports (`ProviderHost`,
  the secret store, the environment identity). It imports no workspace package
  but `harness-core`, `conversation` and `codex-protocol`, and has a replay
  test kit (`./testing`) that the orchestration's replays of Codex build on.
- `packages/harness-antigravity` (`@consola/harness-antigravity`, 42.13):
  Antigravity's harness over `harness-acp`, out of t3's server (its adapter
  and driver, sign-in, managed runtime, status probe, skills, usage reader and
  text generation) with t3's tests of them, a `server` entry point that no
  host registers yet and a test kit (`testing`) the orchestration's registry
  tests run it on. It imports no workspace package but `harness-acp`,
  `acp-protocol`, `harness-core` and `conversation`.
- `packages/orchestration` (`@consola/orchestration`, 42.14): t3's
  orchestration, what was left of t3's server cut down to `orchestration-v2`,
  its persistence, the git it runs and its MCP apps, which turns harness
  events into the thread's record. It names no harness: the host registers the
  harnesses and hands in their drivers and what the orchestration asks of them
  (ports with defaults that know none), and its boundary test walks every chain
  from its source through the workspace packages it imports, refusing any
  `harness-*` but `harness-core` and both agent SDKs (a harness's `testing` kit
  is allowed in its tests). Since 42.54 (CON-222) it holds what it uses of t3's
  `contracts` and `shared` (`src/contracts/`, `src/shared/`), of
  `source-control-core` (the git it runs, `src/sourceControl/core/`, with t3's
  GitHub definition) and of `secret-provider-core` (`src/secrets/core/`, with
  no secret provider); t3's forges, 1Password, devices (`ssh`, `tailscale`) and
  issue trackers stayed with t3 (`packages/orchestration/AGENTS.md`).
- `packages/conversation-client` (`@consola/conversation-client`, 42.24): the
  headless client, a fork of `client-runtime`'s thread path (sign-in with a
  pass, reconnect, resume from the last sequence, resend by `commandId`, the
  presentation helpers and the MCP app host; since 42.27, an ended session
  read from its stored record, through a port the app hands in). The pass the
  app's provider hands in is held in memory, renewed before it runs out and
  sent only to an https origin, http on loopback, or the session gateway's
  address for the session (42.25); with no pass, it runs over a `MessagePort`
  the app relays to its host, as the desktop's main does to the machine host
  (42.26, 42.37). It loads in a browser, importing no workspace package but
  `conversation`, `harness-core`'s contract side and each harness's `client`
  and `settings`, and reaching the machine only through the socket, HTTP
  client or port the app hands in.
- `packages/acp-protocol` (`@consola/acp-protocol`) and
  `packages/codex-protocol` (`@consola/codex-protocol`): the two generated
  protocol clients, for the Agent Client Protocol and Codex's app-server. Each
  is regenerated from a named release of its protocol by its own `generate`
  script, never copied from t3, and `generate:check`, which CI's `package` job
  runs for any package that has it, fails unless the committed code is what
  that release generates (ACP's assets checked by their sha256, Codex's tag by
  its commit); its README says how to move to the next release.

Every harness's client side (`client`, `settings`: its label, icon and
settings form) loads in a browser (its `boundary.test.ts`); a browser build
lets in no other entry of a harness package, and no path to its other files
(`browserBundleGuard`).

`packages/conversation-ui` (`@consola/conversation-ui`, AGPL) draws over the
client. It is no fork but Consola's own view (42.28): the timeline, every
item kind drawn from the client's projection, each as untrusted Markdown
(GitHub's allowlist for raw HTML, images only from origins the app names), and
the composer (42.29), which sends, queues, stops, attaches files (uploaded in
chunks before the message that names them, CON-232) and answers approvals and
questions as the client's commands through a runner the app hands in, opening
no connection itself (its `boundary.test.ts`, and a bundle guard as an
embedder's bundler builds it); `packages/conversation-ui/AGENTS.md` says more.

`packages/host` (`@consola/host`, AGPL) is Consola's own package on the forks,
one package with two programs over a shared core (the thread runtime, the
harnesses it registers, the guards, the RPC server; 42.17, CON-185): the
session host (`src/session/`, with an entry and a bundle of its own, 42.18,
CON-186), which runs one session and serves t3's RPC behind a session pass,
and the machine host (`src/machine/`, `consola-machine-host`, 42.19, CON-187),
many sessions on a Mac over one composition, its record t3's SQLite file in
Consola's state folder, served on a Unix socket only the person's user can
open (`0600`), which desktop main starts and relays (CON-205, "Conversations
Run on the Machine Host"). The Consola packages it imports are
`@consola/runner-protocol`, `@consola/conversation`, `@consola/harness-core`,
`@consola/orchestration` and the harnesses it registers
(`@consola/harness-acp-registry`, `@consola/harness-claude`,
`@consola/harness-codex`, `@consola/harness-opencode`, `@consola/harness-pi`),
and, in its tests, `@consola/harness-testing` and their replay kits. t3's chat
view (`packages/agent-ui`) and the `client-runtime` it ran on were removed in
42.55 (CON-223), once `cloud-web` and the desktop drew conversations with
`conversation-ui`.

A thread's wire leaves out what a tool printed, changed or returned, so a row
reads it only once the person opens it. Both programs serve three reads, for
the session's own thread and its side chats alone: an item whole
(`orchestration.getTurnItem`), a command's output as it runs
(`orchestration.subscribeCommandOutput`, offered as the capability
`commandOutputStreaming`), and one image of an item (`turnItems.readImage`,
Consola's own). A client names an item, never a path: the host takes an image's
path from the item's own record, and answers only PNG, JPEG, GIF and WebP, read
from the bytes, up to 10 MiB (`packages/host/AGENTS.md`, "An item's images").
`@consola/conversation-client/state/item-source` is the client's side of all
three. A command's title is the agent's own description of it, where its CLI
gives one; an approval always shows the command itself.

`apps/runner` (`@consola/runner`, AGPL, the `consola-runner` bin) is a
pool runner: it long-polls the cloud app's shared pool over HTTPS
(`apps/cloud-api/AGENTS.md`, "The runner pool") and starts each session it
claims in a sandbox through `@consola/sandbox` (on E2B, from the
`consola-session` template in `packages/host/sandbox-template/`, which runs the
session host from its bundle, never published), speaking
`@consola/runner-protocol` and logging through `@consola/logging` (the only
three Consola packages it imports). It
loads no agent code: no t3 code, agent SDK, orchestration, harness,
conversation package or host, which its boundary test and a test of the
modules it loads keep true. Read each one's `AGENTS.md` before changing it.

**Their toolchain** is t3's: Effect 4, Vite+ for tests (`vp test run`) and
`effect-tsgo` for types. Every package that typechecks with `effect-tsgo` (the
forks, the host, the runner, conversation-ui and cloud-session-e2e) extends
the root's `tsconfig.base.json`: t3's compiler options and its Effect
language-service rules, whose `overrides` match paths from the root, so they
reach every package's tests and test kits (harness-testing's whole `src/` is
one). Only conversation-ui's browser program declares `plugins` of its own,
which replace the root's whole (its own settings, for a page). `@effect/tsgo`,
which gives the `effect-tsgo` bin, is a root devDependency. The versions of
`effect`, `@effect/platform-node`, `@types/node`, `vite-plus` and the rest are
the `catalog:` entries in `pnpm-workspace.yaml`, at t3's values when the
packages were forked, which every fork but the orchestration names (the
orchestration pins its own), and the host, the runner, conversation-ui and
cloud-session-e2e too; `pnpm-workspace.yaml` names each entry's users. Every
Effect service key starts with its package's name (effect-tsgo's
`deterministicKeys`).

**Their names are Consola's** since 42.51 (CON-219): identifiers and constants
(`CONSOLA_MCP_TOOLS`, `HOST_VERSION`, …), file names, the variables the forks
both set and read (`CONSOLA_THREAD_ID`, …), temporary folders' prefixes
(`consola-…`), metrics, messages ("Consola", never "T3 Code"), the notes
before a message the person did not write (`[Consola: …]`), the client name a
CLI is told and the host's environment route
(`/.well-known/consola/environment`; the host also answered t3's,
`/.well-known/t3/environment`, for t3's own client until 42.55). A t3 name a
fork keeps, keeps it for one of these reasons:

- **Something outside the forks reads it, or did.** t3's copied packages read
  the variables `T3CODE_HOME`, `T3CODE_FEATURE_FLAGS`,
  `T3CODE_TELEMETRY_ENABLED`, `T3CODE_RELEASE_BASE_URL` and `T3CODE_VERSION`
  in the same process until 42.54 (CON-222) cut the last of them, and
  `t3.json`'s scripts get others, such as `T3_PROJECT_ROOT`; renaming them is
  left for later. A client of t3's reads it on the wire (`t3McpApp` beside an
  app's tool result, the `<t3_context>` envelope, the credential owner `"t3"`,
  the `x-t3-orchestration-protocol` header and the MCP route's other headers,
  such as `t3-mode-limit`; the `t3-color-scheme` parameter and
  `t3-mcp-app-document` message of an MCP app's document, which the host
  builds and a page deployed apart frames). Or t3's own services define it
  (its model manifest's `t3CodeRange`, rated against the orchestration's
  `version`, `0.1.13`, t3's release, which the version a CLI is told stays at
  too, and Codex's originator, `"T3 Code"`, which Codex's backend tailors the
  model catalog to, until a catalog read under "Consola" is checked).
- **A record or a model depends on it.** The MCP server t3's adapters give an
  agent (`t3-code`, `t3_code`) and its tools (`t3_thread_send`,
  `delegate_task`, …): models are taught the names, threads store them in
  their tool rows, the presentation reads them back, and factory-spec's team
  prompt names `t3_thread_send`. Renaming them is a follow-up that serves new
  names and reads the old (the desktop's own server is already `consola`, so
  the forks' constants for t3's are `T3_CODE_MCP_SERVER` and the like). The
  same holds for harness-acp's option ids (`_t3/session-mode`, `_t3/empty`),
  stored in model selections; `refs/t3/orchestration-v2/checkpoints`, which a
  thread's checkpoints are found by; t3's project files in a repository
  (`t3.json`, `.t3code/vcs.json`, the git setting
  `branch.<name>.t3-merge-base-ref`); the links a message's text holds
  (`t3-context:`, `t3-citation:`) and the tool content kind `_t3_unknown`; and
  Antigravity's `.t3-rule-copies.json` and `t3-runtime-modes.json` in a
  profile folder.
- **It is t3's own product, which the plan leaves behind.** The
  orchestration's `cloud/`, `cli/`, `device/`, `desktopUpdate/`, `telemetry/`
  and `serviceLauncher.ts` name t3's services (t3.codes, its install script,
  its `t3` CLI, its launchd and systemd units, its telemetry), as does `~/.t3`,
  t3's own state folder when none is given (both hosts give one).
- **It names t3, not Consola.** t3's `LICENSE` and copyright, attribution in
  comments ("t3's `ws.ts`"), the boundary tests' rules that refuse t3's own
  packages by name (`@t3tools/*`, `t3`), and recordings made on t3's machines
  (`/home/replay-user/t3code/…`).

**Their checks are everyone's.** A fork is an ordinary workspace package, so
`pnpm test`, `pnpm typecheck` and CI's `package` job check it, and since 42.52
(CON-220) Biome, Oxlint and CodeQL read it like Consola's own code: Biome
formats it, Oxlint lints it with the repository's rules, and the rules t3's
code has a backlog of (`!` assertions, `Reflect.get`, `any`, empty blocks)
warn in the forks alone, each with its Linear issue beside it in
`oxlint.config.mts` (`FORKS`). Only the generated code stays out: the
protocol clients' `src/_generated` (formatted by their generator, compared
byte for byte by `generate:check`). A test that assumes Linux runs there alone
and says so (`it.runIf`). A branch cut before the forks were formatted merges
by taking its side in each conflicting hunk of a fork file, then running
`tools/format-forks/format-forks.mjs` (Biome's formatting and Oxlint's fixes
for the rules CON-220 fixed by machine, reading the forks from `FORKS`) and
`pnpm run lint`; its README says how. Taking its side reverts CON-220's Mac
fixes to four of t3's tests (`f56c409d`) wherever the branch touched them,
unseen by CI, which runs them on Linux: re-apply them.

## Critical Patterns

### Electron IPC Bridge Pattern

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
- `conversationBridge.ts` - A session's conversation on the machine host: a port to it, the person's folder answers, an MCP app's document address, and a picture an answer embeds by its path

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

### Labs Hide What Has Not Shipped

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

### Terminals Outlive Their Views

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

### Conversations Run on the Machine Host

A session's conversation can run on the machine host (`@consola/host`'s
`consola-machine-host`, many sessions in one process) rather than in a
terminal, and since 42.39 (CON-207) every new session a window asks for does,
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
- **What needs a terminal is not offered to a conversation** (42.40): its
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
- **Folder trust (CON-203, CON-234).** An open in a folder its CLI does not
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
- **Terminal sessions stay terminals (CON-204).** Only a session main made a
  conversation (`onMachineHost`) is opened on the host. Every other, each one
  made before 42.39 included, is a terminal session until it is closed, and so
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
- **An MCP app's document is main's to serve (42.43, CON-211).** It is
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
- **Consola's own tools draw apps (42.47, CON-215).** Every conversation's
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
- **Side chats** (CON-262): `/side` or `/btw` and a question in a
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
- **Main follows every open conversation itself** (42.38, CON-206), with or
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
  request answered). The session's side chats (CON-262, `/side` and `/btw`)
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
  interactive session that ran in a terminal in a run with no host
  (CON-204). `conversation.spec.ts`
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

### Pages Live in One Place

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
  (`browser/guestPolicy.ts`): the workspace's own partition, a web address (or
  `about:blank`), and preferences built from nothing (sandboxed, no preload,
  no nested `<webview>`), never copied from the element. Nothing the renderer
  puts on it is trusted; binding a guest to a tab is checked again
  (`decideGuestBinding`), and every later navigation goes through main
  (`browserBridge.navigate`), never `<webview>.src`.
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
  the cleared partition. A tab on an address also keeps a session that never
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
  centred, in CSS on
  the element it already has (`resolveBrowserViewportLayout`, custom
  properties on `.browser-page`, the `.browser-page-frame` every page has, fill
  or not), never by moving or remaking it, so the page's own `innerWidth` and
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

### Agents Use Pages Without Taking Them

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

### The Side Panel Holds Tabs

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

### The Info Panel States Facts

Between the conversation and the side panel sits the info panel
(`components/InfoPanel/`, `<Panel id="info-panel">`): where the session
runs, its branch and its pull request, said at a glance. Like the side
panel it is view state, kept in the renderer.

- **It is a glance.** Five sections in a fixed order (`INFO_SECTION_IDS`),
  where a later section joins: Environment, Branch, Pull request, Lineage,
  Background. Lineage, the conversation's subagents (t3's word for who started
  whom), is there only while the session's conversation has any: a row each,
  which opens it in the conversation's place, or, inside one, its parent first,
  which goes back. It reads what the window holds (`useHeldSubagents`), and asks
  the host nothing. A row with more behind it opens a tab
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

### Each Workspace Remembers Where It Was Left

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

### Session Identity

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
it (42.40).

A conversation on the machine host (`onMachineHost`) is never launched with
`--session-id`. Its `claudeSessionId` is the host's thread id, which main
opens it by, and not the CLI's transcript id: the Claude SDK writes its
transcript under an id of its own. So nothing that reads a CLI's transcript
by that id (`ClaudeSessionIndex`, `readFirstPrompt`, `readCliNameSince`,
`readConversation`) reads a conversation, and each reader refuses one rather
than take "not found" for "empty": the empty-session reaper keeps it
(`mayBeEmpty`), so a settled conversation is shelved, never deleted;
Regenerate title and a harness switch are not offered for it, and refuse it
in words if a window asks anyway. Main follows its thread instead (42.38): its first message and the title the host generated
name it ("Session Names"), and its turns give it attention ("Conversations
Run on the Machine Host").

### Session Names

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

### Git State Belongs to the Checkout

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

Whether a folder *is* a worktree is asked of git (`readCheckout`, cached per
folder in `checkoutStore`), not inferred from the record: a scope can itself
be a worktree. The info panel's Folder row and the sidebar's worktree line read
that one answer, so they cannot name different branches for one session.

### Worktrees Are Removed, Sessions Stay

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

### Never Type Into a Confirmation Menu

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

### A Steps Run Works in a Checkout of Its Own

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

### What a Write Step Is Held To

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
Claude trusts the folder for it, as slice 1's rule for an item's checkout.
Rerun the canary's rows 29–50 after every CLI upgrade, and record the version
in `SANDBOX_CHECKED_ON_CLAUDE`.

### A Run Parks at a Gate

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

### A Step's Turn Reports Itself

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

### The Factory Folder Applies as a Unit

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

### An Agent's Servers and Skills Are Compiled by Its Driver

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

### Secrets Are Names; Bindings Are the Runner's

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

### A Factory's Servers Are the Engine's

`factory.yml`'s `mcpServers:` defines servers that only a `uses:` step calls
(and, from 5a-3, a tool poll). They are a namespace apart from an agent file's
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

### Harnesses Are Launch Descriptions

A harness is one configured agent CLI: a binary path, a config directory, and
extra arguments. Consola coordinates CLIs rather than embedding them, so a
harness never holds a credential — pointing one at its own
`CLAUDE_CONFIG_DIR` is what gives it a separate login, history and transcripts.

Everything CLI-specific about a terminal lives behind `HarnessDriver`
(`src/main/drivers/`). Supporting another CLI in a terminal means adding a
driver and registering it; nothing in `TerminalService`, `ipc-handlers`, or the
renderer should branch on a driver id.

The drivers are for CLIs that run in a terminal (decision 5 of project 42,
42.40). A conversation on the machine host never goes through one: main hands
the host the harness record whole (`machineHarnessRecord`), and the host's
harness packages drive the CLI. A driver still serves:

- **Every terminal session**: those made before 42.39, which stay terminals
  until closed (CON-204), and those main still launches itself (work items,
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

### Switching a Session's Harness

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

### Hooks Add to the Screen, They Do Not Replace It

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

### Attention Reads a Steadied Status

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

### Ask the CLI What It Can Do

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
probe for its menus (CON-262): its `/` and `$` menus list what the host's
harness found in the session's folder (`server.refreshProviders`, the thread's
own instance and the folder's snapshot, which loads only what the person's
folder answer lets it: `nofolder-<id>` lists no project command or skill), and
its `@` menu the folder's files (`projects.searchEntries`), each through
`conversation-client`'s composer catalog (`@consola/conversation-ui`'s
`AGENTS.md`, "The menus"). Whatever the CLI runs for a command or skill sent
is the host's harness's business.

### Snooze Is Derived in Main, and Never Hides a Question

A snooze is four ledger fields (`snoozedUntil`, `snoozedAt`, `snoozeReason`,
then `wokeAt`/`wakeCause` once it ends), not a field on `Session`: a click must
not fsync the workspace list. `deriveAttention` reads `snoozed` from them and
the clock, beating every status except an open run that holds the session.
The renderer never computes it; snooze views ride the attention push
(`AttentionChange.snoozes`), so windows cannot disagree.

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

### Usage Limits Are Asked of the CLI, Never Guessed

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

### Claude's Own Storage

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

### IPC Channels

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
- `worktree-cleanup:*` - Cleanup preview, "Clean up now", history, and a deleted session's outcome
- `browser:*` - In-app browser tabs, page actions and snapshots; every id is checked against the sender's workspace
- `secrets:*` - A workspace's secret names and bindings (never a value); bind and unbind
- `automations:check-server` - Check server: start a factory server once, on a person's press, and list its tools
- `conversation:*` - A port to a session's conversation on the machine host, which main builds from its own records, the person's answer to a folder question, a picture an answer embeds by its path (`conversation:read-image`), where an MCP app's saved document is served for the window (`conversation:app-document-address`), and the CLI's own sign-in for a session's harness (`conversation:sign-in`, by the session and its failed run)

Every terminal message carries `instanceId`; there is one terminal per session.

## Licensing

Consola is AGPL-3.0-only (`LICENSE`), and every `package.json` says so.
`LICENSE-EXCEPTION` adds one permission to it (below). Five rules follow:

- **Packages other people build against are MIT.** Plugin API types
  (`@consola/plugin-types`), the `factory-spec` schema, the runner protocol
  (`@consola/runner-protocol`), a conversation's wire (`@consola/conversation`,
  a fork of t3's code that keeps t3's notice), integration manifest
  formats: anything a third party compiles against gets its own MIT `LICENSE`
  and `"license": "MIT"`, so plugin and integration authors choose their own
  license. Such a package's source must not import from `apps/*` — that
  would pull AGPL code into it. Its tests may, through a devDependency
  (`@consola/conversation-client`'s `gateway.test.ts` runs
  `apps/session-gateway`): tests are not part of what the package hands out.
- **t3's code stays MIT.** A package forked out of t3code keeps t3's licence:
  `"license": "MIT"` and t3's notice, verbatim, in its `LICENSE`, which
  `.github/scripts/check-licenses.test.mjs` holds to t3's text for every fork
  `oxlint.config.mts` lists (`FORKS`). Consola edits it as its own code, and
  its new files are MIT too ("The packages forked out of t3code", above).
- **A server people use over the network offers its source** (AGPL §13). The
  cloud web app links to the source of the commit it is running.
- **Dependencies must be AGPL-compatible**: MIT, ISC, BSD, Apache-2.0,
  MPL-2.0, LGPL and GPL-3.0 are; GPL-2.0-only is not. CI checks every
  installed dependency's declared licence against the list in
  `.github/scripts/check-licenses.mjs`. Its `CLOSED_SOURCE_SDKS` names the
  closed-source agent SDKs below and their platform packages, each with what
  installs it and where it goes.
- **Closed-source agent SDKs are ordinary dependencies**: the Claude Agent
  SDK and the Cursor SDK (`@consola/harness-cursor`'s), which the harnesses
  drive, each a dependency of its harness package. Their licence never
  blocks a release, a harness or a feature, and they ship as t3code's and
  Orca's desktop apps ship them (decided 2026-11-28, 42.34, CON-202): the
  desktop installer carries the JavaScript of each SDK the machine host
  loads, as an ordinary production dependency beside its bundle
  (`Contents/Resources/machine-host/node_modules`, "Build Outputs"), so
  nothing downloads on the person's Mac. Today that is the Claude Agent SDK
  alone: no host registers Cursor's harness, so nothing loads its SDK and no
  build carries it. It joins when a host registers that harness, which takes
  more than a line: the host must depend on `@consola/harness-cursor`, its
  bundles must stop refusing it (`refuseCursor`, and the check after the
  build that fails on `@cursor/sdk`), and the SDK must join
  `MACHINE_RUN_TIME_PACKAGES` (`packages/host/scripts/stage-machine.ts`).
  Three things never ship:
  - the Claude Agent SDK's own Claude Code executables
    (`@anthropic-ai/claude-agent-sdk-<platform>`): `pnpm-workspace.yaml`'s
    overrides never install them, Claude's harness always hands the SDK the
    person's own `claude` (`pathToClaudeCodeExecutable`), and the desktop
    build fails if one is anywhere in the app;
  - an SDK in a browser bundle: a browser reads only a harness's `client`
    and `settings`. Every browser build Consola makes (cloud-web's, the
    desktop renderer's with its lazy chunks, the website's, and
    `@consola/conversation-ui` as an embedder builds it) runs one guard,
    `browserBundleGuard`, which fails it on an import of an SDK, a
    harness's Node side or what runs the harnesses, naming the importing
    file, and on an SDK in what it writes; CI reads what each build wrote
    again (`check:browser-bundle`). Both output checks find an SDK by its
    name or by a string of its code (`SDK_FINGERPRINTS`), so a renamed copy
    or a file dropped in `public/` fails them, but not a sliver of an SDK
    tree-shaken down to code with no such string: the guard's import rules,
    and the test that each app's config runs it first, are what hold;
  - a copy inside a published package, which declares the SDK as a
    dependency instead: each SDK is a `dependencies` entry of its own
    harness and of no other package, in no field
    (`.github/scripts/check-closed-source-sdks.mjs`, CI's lint job).

  Desktop main reaches the Claude Agent SDK only through the machine host it
  starts: main imports no SDK, harness, orchestration or host, and the
  installer's `afterPack` fails on an SDK anywhere but the machine host's
  `node_modules`. The runner and cloud-api never load agent code (their
  boundary tests). `tools/closed-source-sdks.mjs` lists every place an SDK
  may go and the check that holds each.

  Consola's own deployments (the runner, the `consola-session` template on
  Consola's E2B account) may bundle them inline. `LICENSE-EXCEPTION`, an
  additional permission under AGPL section 7, lets anyone combine Consola
  with them and pass the result on without their source. A new
  closed-source SDK joins `SDK_HARNESSES` (`tools/closed-source-sdks.mjs`),
  `CLOSED_SOURCE_SDKS` and `LICENSE-EXCEPTION`'s list in the same commit,
  which `.github/scripts/check-closed-source-sdks.test.mjs` holds together.

Outside contributions need a signed CLA (`CLA.md`, checked by
`.github/workflows/cla.yml`). It is what keeps relicensing — a commercial
license, an MIT carve-out — possible, so never bypass it.

## Tech Stack

- **Electron 43** - Desktop framework
- **React 19** - UI (with react-router-dom hash routing)
- **Zustand** - State management
- **claude CLI** - AI integration, driven as a subprocess (not a library)
- **node-pty** - Pseudo-terminals (native; rebuilt for Electron on install)
- **@xterm/xterm** - Terminal rendering, plus `@xterm/headless` in the main process
- **@radix-ui/themes** - Component library
- **Vite** - Build tool (dev server at localhost:5173)
- **Playwright** - E2E testing

## Build Outputs

- Main: `dist/main/main/index.js`
- Preload: `dist/preload/preload/preload.js`
- Renderer: `dist/renderer/`, built through `browserBundleGuard` (no closed-source agent SDK, no
  harness's Node side, its lazy chunks included; `tools/closed-source-sdks.mjs`), which
  `pnpm --filter consola run check:browser-bundle` reads again for the SDKs' names and code
- Machine host (the packaged app only, 42.34): `Contents/Resources/machine-host/`, outside the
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
  archive, nested in another package, or under another name, CON-221); on a machine host that is
  not there whole, which means every package the stage
  plans for the architecture (`planMachineStage`), the native builds among them; and on a native
  build in it for another architecture (each Mach-O's header, and any ELF). In development,
  `pnpm run dev` lays out the same stage in `dev-resources/machine-host/` (`stage:machine-host`,
  gitignored), which main starts from ("Conversations Run on the Machine Host").

## Documents Live in Linear

Every design, spec, plan, spike and piece of research is a Linear document
in the Consola workspace, never a file in the repository. Start at the
[Documents index](https://linear.app/consola/document/documents-index-start-here-63df2a55ce30): it lists every document by area and says
how to add one. There is no `docs/` folder any more. On 2026-11-22
everything in it, and the documents that were only in worktrees, moved to
Linear, and each moved document opens with the path it came from. A
`docs/...` path in older code, commits, issues or notes names one of them;
find it in the index.

- **Write every new document in Linear, never as a local file.** This
  overrides any skill that saves to `docs/` by default (superpowers'
  brainstorming and writing-plans, this repository's research-codebase).
  Create it with the Linear MCP tools (`save_document`) and read one with
  `get_document`. A CLI without them asks the person to add the document.
- **Attach it to the project it serves**, or to the Consola team when no
  project fits, and link it from the issues it is for.
- **Title it `Area · Kind: subject`**, for example
  `Automations · Spec: Waiting and long runs (slice 4)`. Put the date it was
  written on its first line, and add it to the index under its section.
- **Upload images to the document.** Zip HTML mocks and link the zip.
- **Point code comments and `AGENTS.md` files at Linear** by the document's
  title and URL, never at a local path.

Direction (where the product is heading, not a spec):
- [North star · Automations](https://linear.app/consola/document/north-star-automations-bba97f65f331) - **The north star for automations**: CI-shaped pipelines defined in files, run by desktop, headless and cloud runners. Read its invariants and decisions before designing anything that touches automations, triggers, connections, runs, agents, factory files, environments, runners, or sharing across an org
- [North star · Automations roadmap](https://linear.app/consola/document/north-star-automations-roadmap-45cd43ac0bf0) - The slice order toward that north star, what each slice delivers, and the contracts each slice must leave true for later ones. Read a slice's entry and its contracts before writing that slice's spec
- [North star · Factories (the earlier direction)](https://linear.app/consola/document/north-star-factories-the-earlier-direction-11a3fbefdb39) - The earlier local + cloud direction ("factories"). Its cloud runner, identity and Run record still stand; its "no workflow engine", "confirm every run" and "org ⊕ repo merge" rules are superseded by the automations north star
- [Cloud roadmap](https://linear.app/consola/document/cloud-roadmap-dbb1abc3c24d) - The plan for Consola Cloud: its projects in order, and which are unblocked

The automations direction in brief:
- An automation is a trigger plus steps, all in YAML/Markdown files (`factory.yml`, `agents/`, `automations/`, `skills/`, `environments/`). Nothing only the UI can express.
- The file decides the route (`if`, `repeat`, `wait`, `gate`). An agent affects it only through declared, schema-validated outputs, never through prose.
- Every agent step is a new session, so each starts with a clean context. Only three things cross to the next step: typed outputs, declared artifacts (documents written and read through Consola's artifact tools, with the handover as the default one), and the shared checkout.
- The files name every side effect, and Consola implements none of them. A push, PR, review, ticket move or Slack post is a `run:` command (a vendor CLI such as `gh` or `acli`), an MCP tool the engine calls (`uses:`), or an agent granted write tools in its definition. Item values reach commands only as environment variables. How strongly an agent with a shell is contained is its environment's declared isolation (`host`, `sandbox`, `container`), never silently downgraded.
- Triggers are generic, `poll` (a command or MCP tool diffed by key, firing again when a declared `changed:` value moves) and `webhook`. Built-in vendor events are YAML manifests over them, not vendor code. Any automation on items can also be run on an item a person picks. Agents name MCP servers, which resolve in the harness's own CLI config.
- Trust is approved per definition version; after that a run is unattended except at gates the file or org policy declares.
- A run is a durable row anchored on an item. A write or `uses:` step is never silently repeated, and a change to an item is delivered at most once, never silently. A run on a pull request works in a checkout of its own and records the commit it read. A step can read what the last run on the same item wrote (`previous`).
- The same files run on every runner. Across an org, factories share by pinned `uses:` references, and only policy flows down.
- Agent files are harness-neutral requirements (tools, MCP server names, skills, outputs, isolation). Each `HarnessDriver` compiles them into its CLI's flags or refuses, and the refusal is checked when the factory applies, never mid-run. Anything Consola reads back (artifacts, outputs) goes through Consola's MCP tools, which every CLI speaks.
