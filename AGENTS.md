# Consola

Consola is a desktop app for working with coding agents. Each session runs an
agent CLI (Claude Code, Codex and others) beside its files, git changes, an
in-app browser and its pull request, in a window per workspace. Consola Cloud
adds the company layer: workspaces and teams, factories of agents, and cloud
sessions that run in sandboxes.

This file is the map. Every app and package with rules of its own has an
`AGENTS.md` (and a `CLAUDE.md` that imports it). Read the one for the code
you are changing before you start.

## What we never compromise on

1. **The CLI owns the conversation.** Consola never reimplements an agent. It
   runs the person's own CLI, in a terminal or through a harness on the
   machine host, so improvements to Claude Code and Codex arrive with no work
   here. Consola's job is the workspace around the agent.
2. **The person stays in charge.** Nothing types into a CLI's confirmation or
   trust prompt, takes the person's keyboard, or moves a session onto a
   harness, model or folder they did not choose. A question an agent asks
   always reaches the person.
3. **Secrets stay out of sight.** No secret goes into a log line, a trace, an
   IPC message, a command line or a browser bundle. No connection credential,
   workspace model key or GitHub token enters a runner or sandbox: model, git
   and GitHub API calls go through `apps/relay` under a session-scoped relay
   token, enforced at runtime by `@consola/sandbox` and in CI by
   `.github/scripts/check-sandbox-secrets.mjs`.
4. **Boundaries are tests.** A package's `boundary.test.ts` says what it may
   import. When one fails, fix the import, not the test.

## Commands

Run them from the repository root, on Node 26.13.1 and pnpm 12.21.0.

```bash
pnpm install                   # in a new worktree, also links the main checkout's .env files
pnpm run dev                   # the desktop app: renderer HMR, main rebuilt and restarted on change
pnpm run dev:cloud             # Consola Cloud: the API (3100) and the web app (5175)
pnpm run dev:cloud:all         # the whole cloud locally: API, web, gateway, relay, runner, tunnel
pnpm run dev:website           # the website and its demo
pnpm --filter <package> test   # one package's tests
pnpm test                      # every package's tests, through Turborepo
pnpm typecheck
pnpm run lint                  # Biome, then Oxlint, as CI runs them
pnpm run lint:fix              # Biome's fixes and formatting
pnpm run test:e2e              # builds, then runs the desktop's Playwright E2E suite
pnpm run build
```

- `pnpm test -- <path>` ignores the path. Filter to the package, or run its
  test runner on the file: `pnpm --filter consola exec vitest run <path>`.
- To run the whole cloud in containers, run `node tools/compose-env.mjs`
  once, then `CONSOLA_COMMIT=$(git rev-parse HEAD) docker compose up --build`
  (on localhost:8080). `apps/cloud-api/README.md` has the setup.
- **Lint.** Biome formats, and lints CSS and accessibility (`biome.jsonc`).
  Oxlint lints JavaScript and TypeScript (`oxlint.config.mts`) with
  type-aware rules that read the workspace packages' types from their
  `dist/`. So `lint:oxlint` builds the packages first, and a bare `oxlint`
  reports false `no-unsafe-*` errors. To turn a rule off for one line, write
  `// oxlint-disable-next-line <rule> -- <why>`; an unused disable fails.
  Rules that warn have a backlog: don't add to it.

## Where code lives

| Path | What it is |
|---|---|
| `apps/desktop` | The Electron app (`consola`): main, preload, renderer, shared |
| `apps/website` | The website. Its demo runs the desktop's renderer over a stand-in bridge |
| `apps/cloud-api` | The cloud's one API and database: accounts, workspaces, factories, runs, sessions |
| `apps/cloud-web` | The cloud's web app |
| `apps/edge` | The cloud's edge: a Cloudflare Worker, the only way from the internet to its services, which also serves the web app's page |
| `apps/session-gateway` | The only way from a browser to a cloud session's host |
| `apps/relay` | The only way from a cloud run to the MCP servers its factory connects |
| `apps/runner` | A runner of the shared pool: starts each cloud session's sandbox |
| `packages/host` | The session host (one cloud session) and the machine host (the desktop's conversations) |
| `packages/orchestration` | Turns harness events into a thread's record |
| `packages/harness-core`, `packages/harness-*` | What every harness builds on, and one harness per agent CLI (`harness-testing` is for tests only) |
| `packages/conversation` | A conversation's wire: ids, items, commands, RPC |
| `packages/conversation-client` | A conversation's headless client |
| `packages/conversation-ui` | A conversation's view: the timeline and the composer |
| `packages/automation-engine` | The automation runner. Its core does no I/O |
| `packages/factory-spec` | The `factory.yml` schema and parser every runner shares |
| `packages/runner-protocol` | What the cloud app and its runners say to each other |
| `packages/sandbox` | Starting and driving sandboxes (E2B) |
| `packages/logging` | How the cloud services log and trace |
| `packages/acp-protocol`, `packages/codex-protocol` | Generated protocol clients. Never edit `src/_generated` by hand |
| `packages/cloud-session-e2e` | A cloud session end to end, with no credential |
| `tools/`, `.github/scripts/` | The repository's scripts and the checks CI runs |

### Read first

| You are changing | Read |
|---|---|
| Anything in the desktop app | `apps/desktop/AGENTS.md`, then its `docs/` file for the area |
| A desktop test | `apps/desktop/AGENTS.md`, "Testing" |
| The cloud API, its database or its routes | `apps/cloud-api/AGENTS.md` |
| Any other app or package | its own `AGENTS.md`, where it has one |
| The website and its Vercel build | `apps/website/README.md` |
| Running the cloud locally | `apps/cloud-api/README.md` |
| How the product looks and behaves | `PRODUCT.md`, `DESIGN.md` |

## Rules that span the repository

- **The desktop's renderer reaches Electron only through its bridge
  services** (`apps/desktop/src/renderer/services/`), never `window.*API`. A
  new API, or a new member of one, must also be answered by the website's
  demo (`apps/website/demo/mock.ts`) and by the renderer tests' fake bridge.
  Both are typed by `Bridge`, so the website's and the desktop's typechecks
  fail until each answers it.
- **Every HTTP route a cloud app serves has a contract.** It is declared in
  Zod with `@hono/zod-openapi` (`app.openapi`, never `app.get`), with every
  status and body. The app's `openapi.json` is generated
  (`openapi:generate`) and committed, and every client calls it through
  types generated from that file (`api:generate`). See
  `apps/cloud-api/AGENTS.md`, "The contract".
- **Workspace data is fenced.** Every company table in cloud-api carries a
  not-null `workspace_id`, and company data refers to people only by id.
  `apps/cloud-api/src/rules.test.ts` and its boundary test hold both.
- **The cloud services log through `@consola/logging`** and nothing else,
  but the edge, a Worker that package cannot run on, which logs JSON lines
  on the console under the same rule. Log ids, kinds and counts, never a
  header, a body, a token or a URL.
- **Every cloud service builds as a container image** from a `Dockerfile` in
  its folder, built from the repository's root, but the edge, which is a
  Cloudflare Worker that wrangler bundles and deploys. An image is the workspace
  pruned to its package (`turbo prune`), never `pnpm deploy`ed: the forks
  ship TypeScript, which Node strips only outside `node_modules`. It holds no
  secret or `.env`, runs as a user that is not root, and takes every setting
  from its environment.
- **Versions are pinned exactly.** Node's version (never a range) is named in
  `engines.node`, CI's setup (`.github/actions/setup/action.yml`), the
  release workflow and the Dockerfiles. The pnpm in `vercel.json` and in
  `tools/image-tools/` matches `packageManager`. Base images are pinned by
  tag and digest. `tools/docker-images.test.mjs` fails when any of them
  drift.
- **Tests stay off the person's machine.** No test reaches the person's own
  agent CLIs, keychain or 1Password, or starts an MCP server other than the
  repository's stubs.
- **Fixtures use fictional names**: the `sprocket` org and its
  `catalog-portal` repository, never a real company or person.

## Licensing

Consola is AGPL-3.0-only (`LICENSE`), with one added permission
(`LICENSE-EXCEPTION`). Every `package.json` names its licence.

- **What other people build against is MIT**, with its own `LICENSE`:
  `factory-spec`, `runner-protocol`, and every package forked out of t3code.
  An MIT package's source never imports from `apps/*`.
- **A fork keeps t3's notice** in its `LICENSE`, word for word
  (`.github/scripts/check-licenses.test.mjs`).
- **Dependencies must be AGPL-compatible**: MIT, ISC, BSD, Apache-2.0,
  MPL-2.0, LGPL and GPL-3.0 are, and GPL-2.0-only is not.
  `.github/scripts/check-licenses.mjs` checks every installed dependency.
- **Closed-source agent SDKs** (the Claude Agent SDK, the Cursor SDK) are
  ordinary dependencies of their own harness package, and of no other
  package. The desktop installer carries the Claude Agent SDK's JavaScript
  beside the machine host. No SDK ever goes into a browser bundle
  (`browserBundleGuard`), and Claude Code's own executables never ship.
  `tools/closed-source-sdks.mjs` lists every place an SDK may go and the
  check that holds it there. A new SDK joins `SDK_HARNESSES`,
  `CLOSED_SOURCE_SDKS` and `LICENSE-EXCEPTION` in the same commit.
- **The cloud web app links to the source of the commit it runs**
  (AGPL §13).
- **Outside contributions need a signed CLA** (`CLA.md`). Never bypass its
  check.

## The packages forked out of t3code

`conversation`, `conversation-client`, `orchestration`, every `harness-*`
package and the two protocol clients began as t3code's MIT code. They are
ours now: edit them like any other package.
Nothing syncs with t3. A fix there can still be copied by hand, with
attribution. They keep t3's toolchain: Effect 4, Vite+ for tests
(`vp test run`), `effect-tsgo` for types, and versions from the `catalog:`
in `pnpm-workspace.yaml`.

Their names are Consola's. A t3 name that stays has one of these reasons,
so don't rename it without a plan for whatever reads it:

- **Something outside the forks reads it**: an environment variable
  (`T3CODE_HOME`), a name on the wire (`t3McpApp`, the
  `x-t3-orchestration-protocol` header), or a name t3's own services define.
- **A record or a model depends on it**: the MCP server `t3-code` and its
  tools (`t3_thread_send`, `delegate_task`), stored option ids, checkpoint
  refs and t3's project files (`t3.json`).
- **It is t3's own product**, which Consola leaves behind (the
  orchestration's `cloud/`, `cli/` and `telemetry/`).
- **It names t3**: the licence, attribution, and recordings made on t3's
  machines.

## CI

- `.github/workflows/ci.yml` checks only the packages a change affects
  (Turborepo's `--affected`, through `.github/scripts/ci-scope.mjs`): each
  one's typecheck, tests and build, and its image when it has a
  `Dockerfile`. `CI`, the last job, is the one required check.
- The package graph cannot see one package reading another's files without
  depending on it. The website's demo imports the desktop's renderer by
  path, and each cloud client reads `apps/cloud-api/openapi.json`. Add a new
  pair like that to `ci-scope.mjs`.
- The lint job also checks licences, that `@consola/harness-testing` is
  only ever a devDependency, where the closed-source SDKs are, and that no raw
  model key or GitHub token can reach a runner or sandbox
  (`.github/scripts/check-sandbox-secrets.mjs`).
- When the API is affected, `API on Postgres` runs its HTTP suites again on
  Postgres 18, production's version (`apps/cloud-api/AGENTS.md`, "Tests").
- `images.yml` pushes the image of every service that runs on Google Cloud
  on each push to main, inside the `images` environment, and tells the
  private infrastructure repository, which decides what runs. A new such
  service joins its matrix.
- The desktop's E2E suite runs in `desktop-e2e.yml`: on every push to main,
  and on a pull request only while it carries the `e2e` label. It does not
  block a merge.
- An outside contributor's runs wait for a maintainer's approval until
  their first pull request merges. `pr-evidence.yml` checks their
  descriptions. `cla.yml` runs on `pull_request_target`, which the
  repository's Actions policy must allow: otherwise it fails to start and
  leaves no check.

## Working here

- Do each feature or fix on its own branch, in a git worktree under
  `.claude/worktrees/`, never in the main checkout.
- Don't commit, push, open a pull request or merge one unless the developer
  asks.
- Commit titles are conventional, in plain words:
  `feat(cloud-web): draw the sandbox coming up`.
- A pull request's description follows `.github/pull_request_template.md`:
  what you verified and saw, screenshots for a UI change, and the `Agent:`
  line.
- Run the narrowest checks first: the package's tests and typecheck, then
  `pnpm run lint`. CI runs the rest.
- Prefer the smallest design that makes the right behaviour unsurprising.
  Don't add machinery because it looks thorough.
- A refusal or failure tells the person why, in words they understand. It
  never fails silently.

## Documents Live in Linear

Specs, plans, research and designs are Linear documents in the Consola
workspace, never files in the repository. Start at the
[Documents index](https://linear.app/consola/document/documents-index-start-here-63df2a55ce30).
This overrides any skill that saves a document to `docs/` (brainstorming,
writing-plans, research-codebase). Title a new one `Area · Kind: subject`,
put the date on its first line, and add it to the index.

The repository holds only what an agent needs beside the code: the
`AGENTS.md` files, and `apps/desktop/docs/`. When you write in them:

- Write the constraints, traps and reasons the code cannot show. Leave out
  what reading the code answers: file catalogs, lists of fields and
  constants, narrated control flow, and the history of how something came
  to be.
- When a rule changes, rewrite the text that states it. Don't append a
  second account.
- Never cite an issue or project number: state the rule itself.
- Keep this file short. A rule for one app or package goes in that folder's
  `AGENTS.md`.
