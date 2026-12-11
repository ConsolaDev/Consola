# AGENTS.md

This file guides coding agents working in `packages/cloud-session-e2e`
(`@consola/cloud-session-e2e`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`.
Paths below are relative to `packages/cloud-session-e2e`.

## What it is

Two tests. `src/standInRecord.test.ts` is quick and starts nothing: it seals
the runner's stand-in record (`@consola/runner`'s `src/testing/standInRecord.ts`)
as the cell does, reads it back through JSON with `@consola/conversation`'s
`readConversationRecord` and folds it with `conversation-client`'s
`foldConversationRecord`, so a drift between those events and the wire shows
there before the slow record case below meets it. `src/cloudSession.test.ts` is
a Consola cloud session end to end, with no Google, no credential and no
sandbox provider. Each of its cases starts:

- the cloud app as it is built, `@consola/cloud-api`'s `dist/main.js`, on a
  PGlite folder of the test's own, serving the shared pool, with every
  variable it reads (`config.ts`) set by the test (`appEnvironment`:
  `DATABASE_URL`, `API_HOST`, `PORT`, `PUBLIC_URL`, a `BETTER_AUTH_SECRET`,
  stand-in Google settings, `RUNNER_SECRET`, a `PASS_PRIVATE_KEY`, a
  `SESSION_SECRETS_KEY` and a `CONNECTION_SECRETS_KEY` made for the run, the
  GitHub App's settings, whose private key is an RSA key the test makes and
  writes to its folder, `GITHUB_API_URL` at the stand-in GitHub below, the
  session relay's settings (`RELAY_SECRET`, `RELAY_URL`, `RELAY_INTERNAL_URL`,
  `RELAY_ALLOW_LOOPBACK=true`) and `LOCAL_SANDBOXES=true`; and
  `RUNNER_WORKSPACE_ID`, the pool's other settings, `TRUSTED_PROXIES`, GitHub
  sign-in's, the webhook secret, email's, Slack's and `BETTER_AUTH_SECRETS`
  empty): the app's `main.ts` loads `apps/cloud-api/.env` for any variable left
  unset, and in a worktree that file is the developer's own. A variable set
  empty is unset to the app but set to that loader, so the file cannot fill it:
  an empty `RUNNER_WORKSPACE_ID` blanks a leftover in that file, which the app
  would refuse to start with;
- the relay as it is built, `@consola/relay`'s `dist/main.js`, with every
  variable it reads (`config.ts`) set explicitly (`RELAY_SECRET`, `API_URL`,
  `HOST`, `RUN_PORT`, `INTERNAL_HOST`, `INTERNAL_PORT`,
  `RELAY_ALLOW_LOOPBACK=true`, `RELAY_ANTHROPIC_URL`, `RELAY_OPENAI_URL`,
  `RELAY_GITHUB_GIT_URL`, `RELAY_GITHUB_API_URL`) so `apps/relay/.env` fills
  none;
- loopback stand-ins (`src/standInGitHub.ts`) for the upstream services
  `cloud-api` and `apps/relay` call:
  - GitHub REST & GraphQL API (`GITHUB_API_URL` and `RELAY_GITHUB_API_URL`):
    answers the calls the pool makes (`GET /installation/repositories`,
    `GET /app/installations/:id`, `POST /app/installations/:id/access_tokens`
    with a made-up `ghs_` token for GitHub's hour or `tokenLifetimeMs`), plus
    `GET /repos/sprocket/catalog-portal/pulls` and `POST /graphql` verifying
    `Bearer <minted session token>` for proxied GitHub REST and `gh` GraphQL
    calls;
  - Git Smart HTTP (`RELAY_GITHUB_GIT_URL`, on its own loopback port):
    `GET /sprocket/catalog-portal.git/info/refs?service=git-upload-pack`
    verifying `Authorization: Basic base64(x-access-token:<minted session
    token>)` for proxied git calls;
  - Anthropic Messages API (`startStandInAnthropic`, `RELAY_ANTHROPIC_URL`):
    `POST /v1/messages` verifying `x-api-key: <MODEL_KEY>` and no
    `Authorization` header, so the test verifies `apps/relay` injects the
    workspace's Claude model key and strips the session relay token upstream;
  - OpenAI Responses API (`startStandInOpenAI`, `RELAY_OPENAI_URL`):
    `POST /v1/responses` (JSON or SSE) verifying
    `Authorization: Bearer <CODEX_MODEL_KEY>` and no `x-api-key` header, so the
    test verifies `apps/relay` injects the workspace's Codex model key and
    strips the session relay token upstream;
  - Runner API tap (`startRunnerApiTap`), a transparent loopback proxy between
    each runner and `cloud-api` capturing every `/api/runner/*` HTTP response
    header and body.
  Every stand-in keeps every token minted (`mints`), every accepted proxied
  call (`restCalls`, `graphqlCalls`, `gitCalls`, `calls`), and every call
  refused (`refused`); after each case none may have refused anything;
- the runner over local sandboxes (`@consola/runner`'s
  `src/testing/localRunner.ts`, on its `localProvider.ts`), with
  `--api-url` pointed at `runnerTap.url` (which proxies to `cloud-api`) and
  `CONSOLA_RUNNER_SECRET` alone of its variables, whose sandboxes are processes
  of the host's session command over a replayed Claude (`@consola/host`'s
  `src/testing/replaySession.ts`, which the test names in
  `CONSOLA_TEST_SESSION_HOST`), made in a short folder of the test's own (the
  runner's `TMPDIR`), so the test can read what the runner wrote into one. Each
  session's claim brings only its relay address and per-session bearer token
  (`CONSOLA_RELAY_URL`, `CONSOLA_RELAY_TOKEN`), while the model keys and minted
  GitHub tokens stay behind `cloud-api` and `apps/relay`.

**Signing a person in without Google.** Each case starts the app three times
on its folder, since PGlite takes one process per folder:

1. With no runner, once, so it makes and migrates the folder; then it stops.
2. With the app stopped, the test writes the person (`user`) and a session of
   theirs (`session`, a random token, no workspace active) into the folder
   with PGlite, the rows Better Auth's own sign-in writes once Google
   answered. Then the app starts again, with no runner, and the person makes
   their workspace through `POST /api/workspaces`, as the web app asks: it is
   born whole (its owner's `member` row, its first team) and becomes the
   session's active workspace. The app stops again, and the test writes the
   workspace's installation of the GitHub App (`github_installation`, the
   stand-in's, connected by the person), the row the app's own GitHub
   callback writes once GitHub answered.
3. With the pool's settings. The person enters the workspace's Anthropic key
   (a made-up one) through `PUT /api/model-keys/claude`, as Settings › Model
   keys does, before the runner starts: the pool offers Claude only with one.

Every request carries Better Auth's session cookie, `better-auth.session_token`
(no `__Secure-` prefix, as `PUBLIC_URL` is http), its value signed with the
run's `BETTER_AUTH_SECRET` as better-call's `signCookieValue` signs it, which
Better Auth's `setSessionCookie` runs: the token, a dot and the base64
HMAC-SHA256 of the token, URI-encoded. A Better Auth upgrade that changes the
scheme fails the case at `POST /api/workspaces` (401). Each request also
carries the web app's origin (`PUBLIC_URL`), as a browser would send it, and
`x-consola-workspace` naming that workspace, as the web app sends it. The app
reads who is asking from the cookie and the person's role from `member`, as
it does for anyone ("Who is asking" in `apps/cloud-api/AGENTS.md`).

Then it asks the app's API as a person would: a session starts (waiting in
the pool's line, naming no runner, until the runner claims it), runs, and is
given a pass. The claim warmed the session's narrowed GitHub token behind
`cloud-api` and gave the runner only the session relay address and bearer
token: the test checks that `workspace/.consola/git-token` does not exist in
the local sandbox, and that the sandbox's variables (`LOCAL_SANDBOX_ENV_FILE`,
recorded because the runner runs with `CONSOLA_TEST_RECORD_SANDBOX_ENV=1`)
hold `CONSOLA_RELAY_URL`, `CONSOLA_RELAY_TOKEN`, `ANTHROPIC_BASE_URL`,
`ANTHROPIC_AUTH_TOKEN`, and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, with
no `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GIT_TOKEN`, `GH_TOKEN`,
`CONSOLA_GIT_TOKEN_FILE`, `CONSOLA_GH_TOKEN_FILE`, workspace model key, or
minted GitHub token. Live requests to `${ANTHROPIC_BASE_URL}/v1/messages`,
`${CONSOLA_RELAY_URL}/git/sprocket/catalog-portal.git/info/refs?service=git-upload-pack`,
and `${CONSOLA_RELAY_URL}/api/v3/repos/sprocket/catalog-portal/pulls` succeed
through the built `apps/relay`, injecting `MODEL_KEY` and the minted GitHub
token upstream without leaking `CONSOLA_RELAY_TOKEN`.
Its host is reached as a page reaches it, through
`@consola/conversation-client` (`packages/conversation-client/AGENTS.md`):
`HostConnection.layerWebSocket` at the address the runner reported (a host's
own, as the pass says, `via: 'host'`, which `readHostAddress` takes as an
origin on loopback), with `gateway` set from the pass's `via` as cloud-web's
page sets it (`throughGateway`), and a pass provider that asks the app's pass
route as the person (`POST /api/cloud-sessions/{sessionId}/pass`, as
cloud-web asks it), so the
client reads the host's descriptor, asks a socket ticket for the pass and
opens the socket with it. `openLiveConversation` follows the session's
thread, the `simple` fixture's message goes through the conversation's
`command` (`startThreadTurn`), and the host's answer and its title show in the
client's projection; the title reaches the app too. A person's stop ends the
session and its sandbox's processes; the test then says the session ended, as
a page does once it reads it stopped: the client lets the host go, a second
message is refused (`ConversationEndedError`), and the record is read from the
app's record route (`GET /api/cloud-sessions/{sessionId}/record`, the
`ConversationRecordSource`): the real host printed it as it went and finished it
when the runner asked, before the sandbox's stop, so once the
runner has sealed it the conversation switches to it (`stored`, from the
`record`, `sealed` by the `runner` and whole), and what it shows is what was
seen live, and the thread's end past it: the host stops its thread before it
prints `record-done`, so the record also holds what it stored then, after the
page let the host go (the provider session, stopped). A page opened after
the end then reads that record alone (`openStoredConversation`, from the
session's `endedAt`, as cloud-web's `openStoredSessionChat` opens one, with no
host and no pass asked for) and shows what the page that saw the end shows:
the same record, at the same sequence, folded into the same projection. The
second case runs with the stand-in's tokens lasting 62 seconds (under
`cloud-api`'s 15-minute `GIT_TOKEN_REFRESH_SECONDS`, with `until = expiresAt -
60 s` giving `apps/relay` a ~2-second cache window): repeated Git Smart HTTP
and GitHub REST calls through `apps/relay` using the same
`CONSOLA_RELAY_TOKEN` transparently rotate to a newly minted GitHub token
upstream without ever writing a token into the sandbox, and every minted token
and the relay token stay out of every log, runner response, and answer ("No
real credential"). The third case is an adversarial isolation and leak audit
running on `STAND_IN_HOST` with both workspace keys configured in realistic
shapes (`sk-ant-api03-...` for Claude and `sk-proj-...` for Codex): for a
Claude session and then a Codex session on the same workspace, it recursively
scans every file in each sandbox folder (`assertNoSecretsInSandboxDir`) and its
environment variables against raw, URL-encoded, base64, JSON-escaped, and Git
`Basic` base64 forms of both model keys and every minted GitHub token; proves
allowed model (`POST /model/claude/v1/messages`, `POST /model/codex/v1/responses`
JSON and SSE), Git Smart HTTP, GitHub REST, and GitHub GraphQL (`POST
/api/graphql` with `Authorization: token ...`) calls inject upstream
credentials without leaking the relay token; proves cross-harness (`403`) and
cross-repo (`403`) requests are refused without reaching upstream; proves
stopping each session immediately revokes its token on `POST
/api/relay/session/resolve` (`410 { error: 'ended' }` for both `target: 'model'`
and `target: 'git'`); and proves neither model key nor any minted GitHub token
appears in any captured `/api/runner/*` response or process log. A case names
what it changes with `itOn` (the lease, the tokens' lifetime, what the first
runner's sandboxes run and where they are), which `beforeEach` reads by the
case's name; every other case runs on the app's defaults, GitHub's hour and
`simple` in sandboxes of the runner's own.

**A session outlives its runner** ("Cloud · Design: Shared runner pools",
"Leases and takeover",
https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38).
Three cases run on a short lease (`RUNNER_LEASE_SECONDS=12`, twice the app's
shortest, so a runner a loaded machine stalls for a few seconds keeps it), their
first runner's sandboxes on a root of the machine's (`CONSOLA_TEST_SANDBOX_ROOT`:
each `<root>/<id>/` with its record, `sandbox.json`, so another runner process
attaches to it), replaying t3's `multi_turn` on the real host (two messages,
each answered in a turn of its own, as `@consola/host`'s `session/bin.test.ts`
takes a session over; `simple` has one), whose follow script runs the host's
own `src/session/main.ts` (`CONSOLA_TEST_FOLLOW_HOST`). The page reaches the
host straight (`via: 'host'`) and gets the first answer. Then the first runner
goes away: SIGKILL, as a crash, or SIGTERM, as a deploy, on which it exits 0
and leaves the session running (no end said, no seal, no release). Its lease
runs out at the app, whose sweep (every 4 s) offers the session for takeover,
and a second runner, started on the same root with a temporary folder of its
own (`TMPDIR`: the host refuses a follow socket in a folder others may open),
claims it, attaches to its sandbox and runs its follow script there, and holds
the session once the host said `ready` to the follow: its log says so (the case
waits for that line, since a person's stop before it ends the takeover with no
end said, and the follow program takes seconds to load on a loaded machine),
its follow runs, and the app holds the session `running` at the same address. Throughout, the page keeps the socket it opened, `server.probe`
answers on it, and the session's host runs on: no runner is on the chat's way.
A second message is answered; the person stops the session, and the second
runner asks the host to finish, seals the record and stops the sandbox, the
host the first runner started included. The record is `sealed` by the
`runner`, whole (`cutOff` null), both turns in it, and folds to what the page
followed live, as a page opened from the record alone does. In the third case
the second runner's sandboxes are from a template made before the follow
script (`CONSOLA_TEST_FOLLOW=missing`, which exits 127): it cannot take the
session over and lets its lease go at once, so the app ends the session
`failed`, `runner_lost`, and seals the record it holds `unfinished`, by
`consola`: what the first runner had copied before it was killed, the first
answer at least and nothing past what the page saw live (the page waits
`COPY_CATCH_UP_MS` once its turn settled, since the runner sends what the host
printed within a second, a margin that a loaded machine may outrun; where the
copy is whole, it folds to what the page followed). Nothing stopped
that sandbox, so its host runs on (on E2B, until its lifetime runs out), and
the test ends it. The other cases that start another runner do so before any
session runs, so the runner they stop leaves nothing to take over.

A pass from the app lives five minutes (`PASS_LIFETIME_SECONDS`), and the
client renews one 30 seconds before it runs out, so no case runs long enough
to see a renewal; `conversation-client`'s `gateway.test.ts` follows a thread
across renewals of eight-second passes through the gateway's own code.

The record's case starts the runner again with its sandboxes running the
runner's stand-in host with `--record` (`@consola/runner`'s
`src/testing/standInHost.ts`, which prints the record `standInRecord.ts`
holds: a short thread's stored events, in the wire's JSON, fixed, so its
expectations are; the real host's record is the first case's). The app holds
the session's record
`copying` while it runs (`GET /api/cloud-sessions/{sessionId}/record`), and
once a person stops it, sealed by the runner and whole: its head names the
session's thread, its events are the stand-in's, and its end is the runner's.
Then a page opened after the end reads it through the client from the record
alone (`openStoredConversation`, from the session's `endedAt`, with no host
and no pass): `sealed` by the `runner`, whole, and folded into the stand-in's
thread as its live stream would be. It is whole because the runner asks the
host to finish before it stops the sandbox (the template's finish script, which
a local sandbox has too: SIGTERM, on which the stand-in prints its last word),
as it does on E2B, whose stop destroys the sandbox at once
(`apps/runner/AGENTS.md`, "A ready host finishes first").

The MCP app's case starts the runner again with its
sandboxes replaying t3's `claude_mcp_tool_presentation` fixture on the real
host (`REPLAY_APP_SESSION_HOST`; `replaySession.ts` takes the stand-in server
`replayScrapeApp` holds for that fixture, since a local sandbox gets none of
the test's variables), whose scrape is an MCP app with a declared policy. The
person's client sends the fixture's message, follows the turn to its end,
stops the session and reads it back from its record: sealed by the runner,
whole, no document left out, its one app document named with its hash and the
scrape's policy, and the stored conversation's tool row naming it. Then the app
restarts with a gateway configured and app documents' origins
(`APP_DOCUMENTS_URL`), and gives the person the document's address: the
session's app origin on the gateway
(`<id>-<tag>.apps.localhost`), with a grant whose `sub` is the person. Its
gateway route (`GET /api/gateway/sessions/{sessionId}/app-documents/{attachmentId}`,
for that person) refuses a caller with no secret and answers the gateway's:
the copy the runner carried out, whose SHA-256 and length are its entry's.
Where `*.localhost` resolves, the gateway as it is built (its `dist/main.js`,
with `APP_DOCUMENTS_URL` and `WEB_URL`) then serves that address exactly as
`mcpAppDocumentResponse` answers the document (body and headers, the policy
and the web app's origin as the one ancestor), and nothing without its grant.

The gateway's case runs a session through the session gateway
(`apps/session-gateway`, built: its `dist/main.js`). The app starts again on
its port with `GATEWAY_SECRET` and `SESSION_GATEWAY_URL`
(`http://{session}.sessions.localhost:<port>`), where the runner's next call
reaches it, and the gateway starts beside it with the same secret, the app's
address and the public half of the pass key alone. The session's answers and
its pass name its gateway address (`<id>-<tag>`), never the sandbox's, and the
pass says so (`via: 'gateway'`); the app gives the gateway, and only it, the
sandbox's route; a refused pass reads at the gateway exactly as the host
words it; the client takes the address as the gateway's for that session
(`readHostAddress` with `gatewaySessionId`) and would refuse the sandbox's
own as one; the client, through the gateway (`gateway: true`, from the pass's
`via`: a ticket at the session's address for the app's pass, then the socket
there), gets the fixture's answer; the app restarts while that
socket is open, and the same socket still answers (`server.probe`, with the
supervisor's generation unchanged and no failure); and once the session is
stopped the gateway reaches its host no more. Every variable the app reads is set by the test,
`LOCAL_SANDBOXES=true` and the gateway's settings included (empty for the
other cases), so the developer's `.env` fills none. The case needs
`*.localhost` to resolve to loopback, as browsers and most systems' resolvers
(macOS's, systemd-resolved's) do; where it does not, it is skipped, and says
so on stderr.

The sandbox link's case restarts the app with a gateway and
`SANDBOX_LINKS_URL` (`http://{link}.links.localhost:<port>`), starts the
runner again with its sandboxes running the stand-in host with `--link`
(`@consola/runner`'s `src/testing/standInHost.ts`: a page on a port of its
own, and its `sandbox-link` line, as the host prints one for the agent's
`consola_sandbox_link`), and starts the gateway as it is built. The app lists
the link for the person, at `<session id>-<port>.links.localhost`, theirs alone
and open until the session ends; the address the person is given carries a
grant, which the gateway trades for its own HttpOnly cookie with a redirect;
with it the page answers, the gateway's cookie never reaching the sandbox and
the page unable to set it, or one for every link; a redirect to the sandbox's
own address comes back as the link's; without it a visit goes to the web
app's `#/links/<session id>/<port>`; the grant opens no other port's link;
the app gives the gateway the link's route only for the person; the person
shares it with the workspace and narrows it back; and once the session stops,
the app lists it ended, gives no address and no route, and the gateway opens
it no more. Like the gateway's case, it needs `*.localhost` to resolve.

## Rules

- **No CLI of the developer's runs.** The test process takes the host's setup
  file (`vite.config.ts`, `@consola/host`'s `src/testing/setup.ts`: a temporary
  home, no CLI variable, a `PATH` of fake CLIs), and every process it starts
  runs on a machine of the test's own (`@consola/host`'s
  `src/testing/machine.ts`). After each case, every fake CLI's recorded call
  must have seen that machine's home and no config folder.
- **No real credential.** Every secret is made by the test or is a stand-in,
  and none (in raw, URL-encoded, base64, JSON-escaped, or Git `Basic` base64
  form via `encodedFormsOf`) may show in what the app (each of its runs), the
  relay, the gateway or any runner printed (one a case stopped or killed, and
  the one that took its session over), nor in any entry logged where the
  conversation client runs (the client's fibers and the test's, each entry kept
  whole as JSON: its message parts, its cause and its annotations): the pool's
  token, the relay's secret, each session's relay token, both workspace model
  keys (`MODEL_KEY` and `CODEX_MODEL_KEY`), every token the stand-in GitHub
  minted (rotated ones too), the auth secret, the gateway's secret, the pass
  key, the session secrets key, the connection secrets key, the GitHub App's
  client secret and private key, the person's session token and every pass, the
  client's included. None but the person's session token and passes may show in
  what the app answered the person (`answeredBodies`), none but each session's
  relay token may show in any captured `/api/runner/*` HTTP response
  (`runnerTap`), and neither model key nor any minted GitHub token may appear
  in any file, symlink, or environment variable inside any sandbox directory
  (`assertNoSecretsInSandboxDir`). The processes it starts get none of the
  runner's secret variables (`RUNNER_SECRET_VARIABLES`: its token, an E2B key),
  none of the variables it no longer reads (`NO_LONGER_READ`: a git token, an
  API key), both of which the runner's `localProvider.ts` hands on, and no
  `CONSOLA_` setting from the developer's shell, only the test's stand-ins.
  Fixtures use Acme, Sprocket and the `sprocket` org.
- **Nothing is left running.** A case ends its sandboxes, every runner, the
  runner API tap, the relay, the app, the stand-in GitHub (REST + GraphQL +
  Git), the stand-in Anthropic API, and the stand-in OpenAI API, and the
  teardown kills whatever a failed case left: every runner it started, the
  processes below them, and every process group the sandboxes on the root
  recorded (`sandbox.json`'s `pids` and `hostPid`: a sandbox's commands outlive
  the runner that started them). The test reads only those numbers and ids from
  a sandbox's record, which holds its variables, the session relay token among
  them.
- **It uses the host's and the runner's testing rings by path**, as
  `@consola/conversation-ui`'s browser tests use the host's; `packages/host/AGENTS.md`
  ("The rings") and `apps/runner/AGENTS.md` ("Tests") list what it
  reaches, so a change there runs this test too.

## Running it

```bash
pnpm exec turbo run test typecheck --filter=@consola/cloud-session-e2e
```

Turborepo builds what the test spawns first (`^build`): its `devDependencies`
name the cloud app, the relay, the session gateway, the host, the runner and
the packages they load from `dist/` (`@consola/runner-protocol`,
`@consola/sandbox`), and PGlite at the app's version, which writes the person
into the app's folder.
`pnpm --filter @consola/cloud-session-e2e test` alone builds nothing: on a
fresh checkout, or after changing one of those, run the line above (a case
with no `dist/main.js` fails at once, naming it). CI checks the package in a
job of its own, on Linux, as every workspace package
(`.github/scripts/ci-scope.mjs`), whenever a change reaches the cloud app, the
host, the runner or anything they load. The typecheck is the host's
(`effect-tsgo`), since the test loads the host's own modules and, through
them, t3's server.
