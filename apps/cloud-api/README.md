# Consola Cloud: cloud-api

Consola Cloud's API: one app, with one database. It holds the accounts
(sign-in with Google, GitHub or an emailed code, sessions, the workspaces
people make and who is in each) and
what each workspace holds: its teams, its factories with their files,
versioned, the runs of those factories, the GitHub App installations it
connects and the events GitHub sends for them, and the cloud sessions its
runner runs in sandboxes. The web app is `apps/cloud-web`; the browser only
talks to the web app, which proxies `/api` to this service.

Sign-in is open to anyone with a verified email address, through Google, GitHub
(when its sign-in app is configured) or a code emailed to them (when email is),
and anyone signed in can make workspaces. It is for local use only, until a
later round limits it to the company.

Every route is in `openapi.json`, generated from the routes themselves, but
Better Auth's own (`/api/auth/*`). `AGENTS.md` holds the rules.

## Start fresh

Until 2026-11-26 Consola Cloud was two apps, `apps/cloud-global` and the
regional cell `apps/cloud-region`, each with its own `.env` and database. This
app replaces both, and its migrations start again at `0000`, so a database
either of them made is not migrated. Start fresh:

1. Delete `apps/cloud-api/.data` if it is there (and the old apps' `.data`
   folders, which nothing reads any more).
2. Make `apps/cloud-api/.env` from `.env.example` (next sections). Values
   from the old `apps/cloud-global/.env` carry over (`BETTER_AUTH_SECRET`,
   Google, the GitHub App, the webhook secret, the tunnel), and so do the
   runner's from `apps/cloud-region/.env` (`RUNNER_SECRET`, `PASS_PRIVATE_KEY`).
   `CELL_TOKEN_PRIVATE_KEY`, `CELL_URL_EU`, `CELL_URL_US`,
   `CELL_PUBLIC_KEY_EU`, `CELL_PUBLIC_KEY_US` and `CLOUD_GLOBAL_URL` are gone.
3. Sign in again and make your workspaces again: the old ids are gone.

## Create a Google OAuth client

1. In the Google Cloud Console, create or pick a project.
2. Configure the OAuth consent screen.
   - With a personal Google account, choose External, leave it in testing mode
     and add your own account as a test user.
   - With a Google Workspace organisation, Internal is the better choice.
3. Credentials, Create credentials, OAuth client ID, Web application.
   - Authorised JavaScript origin: `http://localhost:5175`
   - Authorised redirect URI: `http://localhost:5175/api/auth/callback/google`
4. Put the client ID and secret into `apps/cloud-api/.env` (next section).

## Sign in with GitHub, or with an emailed code

Google is always offered. The sign-in page offers the other two ways when the
API is set up for them (`GET /api/sign-in/methods` says which), and marks the
one a browser last signed in with ("Last used", from a cookie the API sets once
a sign-in succeeds). A person whose verified address is the same on two ways is
one account.

**GitHub** needs a GitHub OAuth app of its own, apart from Consola's GitHub
App (which connects a workspace's repositories; "Connect GitHub", below):

1. GitHub, Settings, Developer settings, OAuth Apps, New OAuth App.
   - Homepage URL: `http://localhost:5175`
   - Authorization callback URL: `http://localhost:5175/api/auth/callback/github`
2. Generate a client secret.
3. Put both into `apps/cloud-api/.env` as `GITHUB_SIGN_IN_CLIENT_ID` and
   `GITHUB_SIGN_IN_CLIENT_SECRET`, both or neither.

A GitHub account signs in only with a verified email address, its primary one
unless its public one is verified.

**An emailed code** needs email, as invitations do: `RESEND_API_KEY` and
`EMAIL_FROM` ("The session gateway" table, below). The code has six digits and
works once, for ten minutes and three wrong tries; the database keeps only its
hash. The first sign-in with one makes the account, named as typed on the
sign-up form, or by the part of the address before the `@`. Resend's test
address `delivered@resend.dev` takes an email and delivers it to nobody, which
shows the page's code step without sending anyone a code.

## Run

```bash
pnpm install
cp apps/cloud-api/.env.example apps/cloud-api/.env   # then fill in the values
pnpm dev:cloud
```

`BETTER_AUTH_SECRET` starts empty, and the API will not start until you set
one (`openssl rand -base64 32`). In a git worktree whose main checkout has
an `apps/cloud-api/.env`, `pnpm install` links that file instead
(`pnpm link-env`): skip the copy there, which would write through the link
into the main checkout's file.

Open `http://localhost:5175`. `pnpm dev:cloud` starts the API and the web app
together. The API listens on `127.0.0.1:3100`, where the web app's proxy and
the runner expect it, so leave `API_HOST` and `PORT` unset unless you also
change `apps/cloud-web/vite.config.ts` and the runner's `--api-url`.
`.env.example` documents every variable. The API refuses to start, naming each
bad variable, if one is missing or wrong.

In a container, set `API_HOST=0.0.0.0` (the image does: "Run the whole cloud
with Docker", below), and name the proxies in front of the
API in `TRUSTED_PROXIES` (addresses and ranges, separated by commas). Sign-in
is limited per client address, which the API reads from `x-forwarded-for`,
taking a proxy's word for it only from this machine or from those:

- **Name every proxy** a request passes through. Everybody behind one left out
  shares one limit.
- **Name proxies alone**, in ranges as narrow as you can, such as
  `10.0.4.7,fd00:4::/124`. Never name an address a proxy sees callers from: a
  VPN's, or a cluster's pods or nodes. A caller at a named address can write
  whatever client address it likes.
- **Each proxy must see callers' real addresses.** In Kubernetes, that is
  `externalTrafficPolicy: Local` on the ingress's Service, or the load
  balancer's own equivalent; otherwise the ingress sees a node's address.
- **Each must add its caller's address** to `x-forwarded-for`, or set the
  header to it, never pass the caller's own on.
- **No way around them.** Nothing but those proxies may be able to reach the
  API's port, or a proxy past the one before it.

`GET /api/health` answers 200 `{"ok":true}` when the API reaches its
database, and 503 `{"ok":false}` when it does not.

By default the data is PGlite (Postgres in-process) in a folder under
`apps/cloud-api/.data/` (`DATABASE_URL` in `.env.example`). Deleting
`.data` resets the local database.

Every workspace is made in the deployment's region: `REGION`, `eu` when
unset. No route moves a workspace to another.

## Run the whole cloud with Docker

Every service of the cloud builds as a container image from this repository
alone, each from the repository's root: `apps/cloud-api/Dockerfile`,
`apps/cloud-web/Dockerfile`, `apps/session-gateway/Dockerfile`,
`apps/relay/Dockerfile` and `apps/runner/Dockerfile`. `compose.yaml`, at
the root, runs them on one machine with Postgres, and needs Docker alone:

```bash
node tools/compose-env.mjs                                  # once: .env, with fresh secrets
CONSOLA_COMMIT=$(git rev-parse HEAD) docker compose up --build
```

Then open `http://localhost:8080`.

- **Settings** come from one file, `.env` at the repository's root, which
  compose reads for itself; never from the apps' own `.env` files, which are
  `pnpm dev:cloud:all`'s. `tools/compose-env.mjs` writes it with secrets made
  for this machine and says what each line is for. It never replaces a
  `.env` that is there, and needs Node alone, or Docker alone:
  `docker run --rm -v "$PWD:/repo" -w /repo node:26.13.1-trixie-slim node tools/compose-env.mjs`.
  What the API and the gateway share (`GATEWAY_SECRET`,
  `SESSION_GATEWAY_URL`, the pass key's two halves) is in it once, and
  compose hands each service only the variables it reads.
- **Signing in** needs a way that works there. The file's Google client is a
  placeholder that lets the cloud start: make one ("Create a Google OAuth
  client", above) with `http://localhost:8080` as its origin and
  `http://localhost:8080/api/auth/callback/google` as its redirect URI, or
  set GitHub's sign-in or Resend's email.
- **The commit.** Each image names the commit it was built from, in its OCI
  labels and, for the web app, in the page's source link (AGPL §13), and a
  build that is handed none, or not a whole one, stops. A Docker build has no
  `.git` to ask, so the shell names it: `CONSOLA_COMMIT=$(git rev-parse HEAD)`.
  Build from a commit whose source is public, with nothing changed beside it.
- **What listens**, on this machine only: the web app on `8080`, with `/api`
  on its origin; the session gateway on `3200`, each session at
  `http://<id>-<tag>.sessions.localhost:3200`; the relay's run door on `3300`;
  Postgres on `5432`. The API's port is published nowhere. The web app's front
  door (Caddy, `apps/cloud-web/Caddyfile`) is the one proxy before it, at a
  fixed address on a network of its own, which is the API's
  `TRUSTED_PROXIES` ("Run", above), and it sets `X-Forwarded-For` to the
  address its caller connected from. It writes no access log, and its error
  log (a 502 while the API is down) takes an invite's or a Slack link's token
  and every query out of the address it names. To move a port, change it in a
  `compose.override.yaml` beside `compose.yaml` (compose reads both), and the
  address in `.env` that names it (`PUBLIC_URL`, `SESSION_GATEWAY_URL`…).
- **Behind a proxy, such as Cloudflare's tunnel.** People on other machines,
  E2B's sandboxes (the relay's run door) and GitHub's and Slack's events need
  a public address, and a tunnel (`cloudflared`) in front of this machine is
  the simplest one: the same shape as Consola's own cloud, with Cloudflare in
  front. The front door then sees the tunnel as every caller, so tell it whom
  to believe about the client: the proxy's address in `TRUSTED_PROXIES`
  (ranges separated by spaces) and the header it names the client in, in
  `CLIENT_IP_HEADERS`. It takes them from that proxy alone, and still hands the
  API one address, so the API's `TRUSTED_PROXIES` stays the front door's:

  ```yaml
  services:
    cloud-web:
      environment:
        TRUSTED_PROXIES: 172.30.80.20/32 # the tunnel's container, on the edge network
        CLIENT_IP_HEADERS: CF-Connecting-IP
  ```

  Without them, every request reads as the tunnel's, so every person shares
  one sign-in limit and every session records the tunnel's address.
- **Postgres** is 18, the version Consola's cloud runs (Cloud SQL), and keeps
  its data in the `consola-cloud-postgres-18` volume.
  `docker compose up -d postgres` still starts Postgres alone, with no `.env`
  ("A real Postgres", below).
- **The runner** joins with `docker compose --profile runner up`, once `.env`
  holds `E2B_API_KEY` and the session template is built on that E2B account
  (`packages/host/sandbox-template/README.md`). It shares the API's network,
  so it calls the API on loopback, the one plain-http address a runner takes;
  without its key it stops at once, saying so. A sandbox on E2B cannot reach
  this machine, so the relay (`RELAY_URL`) and GitHub's and Slack's events
  need a tunnel here, as in development.
- **The GitHub App's key** is a file. Mount it in `compose.override.yaml` and
  name its path inside the container in `.env`
  (`GITHUB_APP_PRIVATE_KEY_PATH=/run/secrets/github-app.pem`):

  ```yaml
  services:
    cloud-api:
      volumes:
        - /path/to/your-app.private-key.pem:/run/secrets/github-app.pem:ro
  ```

  A setting of `.env.example` that `compose.yaml` does not pass on goes there
  too, under the service's `environment`.
- **One image at a time**:
  `docker build -f apps/cloud-api/Dockerfile --build-arg CONSOLA_COMMIT=$(git rev-parse HEAD) -t consola-cloud-api .`
  from the repository's root. Each Dockerfile says what its image runs and
  where it listens. Each image runs as a user that is not root, holds the
  production dependencies alone, and holds no `.env` or key (`.dockerignore`):
  every setting arrives as an environment variable when it runs. CI builds
  the image of every service a change affects, and pushes it nowhere.
- **Consola's own cloud** runs the API's, the relay's and the runner's images
  on Cloud Run, behind Cloudflare, and serves the page from a Cloudflare
  Worker rather than this front door ("Cloud · Plan: Going live with
  Cloudflare in front and GCP behind", in Linear). Where each image listens is
  a setting: the API and the session gateway take `PORT`; the relay its two
  doors' `RUN_PORT` and `INTERNAL_PORT`, with `INTERNAL_HOST=0.0.0.0` where
  its internal door runs as a service of its own; the runner listens on
  none. Each stops on SIGTERM, which Cloud Run sends before it stops an
  instance. The relay's internal door there admits the API's service account
  alone, so the API runs with `RELAY_INTERNAL_ID_TOKEN=google`: each call to
  it also carries the API's Google ID token for `RELAY_INTERNAL_URL` (the
  door's run.app address, an audience Cloud Run takes by default), from the
  metadata server, in `X-Serverless-Authorization`, which Cloud Run checks;
  `Authorization: Bearer <RELAY_SECRET>` reaches the relay unchanged. The
  session gateway sees its own run.app name in `Host`, so it runs with
  `FORWARDED_HOST_HEADER=x-consola-host`, the header the Worker names the
  browser's host in (`apps/session-gateway/README.md`).
- **What an image is built from is pinned** (`tools/docker-images.test.mjs`
  holds each pin). Every base image and the Dockerfiles' frontend
  (`# syntax=`) name an exact tag and its digest, the same digest in every
  Dockerfile. To move one, read what its tag names now and put that digest in
  every Dockerfile that uses it:
  `docker buildx imagetools inspect node:26.13.1-trixie-slim --format '{{json .Manifest.Digest}}'`.
  Turborepo and pnpm come from `tools/image-tools/`, installed with `npm ci`,
  which refuses a tarball whose sha512 is not the lockfile's. To move one,
  change its version there (pnpm's in `allowScripts` too, which lets its
  install script link its binary), then run
  `npm install --package-lock-only` in that folder.

## Connect GitHub

A workspace connects GitHub by installing Consola's GitHub App from the web
app's Settings, on its Connections page. The API starts without it: with none of the app's
settings set, the page says GitHub is not configured here. Set all four or
none, or the API refuses to start.

Register a development app of your own (GitHub, Settings, Developer settings,
GitHub Apps, New GitHub App), separate from the one a deployment uses: an app
has one webhook address, so each environment needs its own.

- **Callback URL:** `http://localhost:5175/api/github/callback`, the web app's
  address, so the redirect back carries your session cookie. It is the first
  (and only) callback URL: Connect's sign-in names none, so GitHub sends you
  back to the first.
- **Request user authorization (OAuth) during installation:** on. The
  `installation_id` in GitHub's redirect can be forged, so Consola exchanges
  the redirect's one-time code for your GitHub token, checks with GitHub that
  you own the account the installation is on, then revokes the token. GitHub
  greys out the Setup URL once this is on; the callback replaces it.
- **Webhook:** Active, its URL your Cloudflare tunnel's address plus
  `/api/github/webhooks`, and a secret: see "Receive GitHub's webhooks"
  below.
- **Repository permissions:** Metadata read, Contents read and write, Pull
  requests read and write, and Workflows read and write. Each token Consola
  mints is narrowed below these. Workflows is there because a cloud session's
  agent may fix a repository's CI as well as its code. The risk is the one
  named in "Cloud · Design: Shared runner pools" (https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38),
  "Agents can change CI": CI runs with the repository's secrets, and an agent
  can be steered by text other people wrote. Branch protection and required
  reviews of `.github/workflows/` (CODEOWNERS) are the repository's guard, and
  Consola adds none. An app registered before Workflows was added needs it
  switched on, and each existing installation's owner must then accept the new
  permission on GitHub, which asks them. Until they do, session tokens are
  minted without it, and GitHub refuses a push under `.github/workflows/`
  there. Keep the app's webhook Active: GitHub sends every app the
  `installation` event (an owner accepting a permission sends it), and it
  makes Consola read the installation again.
- **Organization permissions:** Members read. It is how Consola tells an
  organisation's owners, who may connect its installation, from its members,
  who can reach it but may not. Without it, connecting an organisation fails
  with "GitHub isn't answering", and the API logs which permission is missing.
- **Where it can be installed:** only on this account, for development.

Then, on the app's General page, note the client ID and the slug (the name in
`github.com/apps/<slug>`), generate a client secret and a private key, and set
`GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_SLUG` and
`GITHUB_APP_PRIVATE_KEY_PATH` (the full path to the downloaded `.pem`, outside
the repository: `.gitignore` covers `.env` files, not keys).

Connect only from Consola. An installation made on GitHub directly is never
recorded for a workspace: Connect sends GitHub a state only your session can
finish with. Connect starts with GitHub's sign-in for the app
(`github.com/login/oauth/authorize`), which always sends you back:

- If you own accounts (your own, or organisations you are an owner of) that
  have the app installed already, and no workspace holds those installations,
  the Connections page lists them: press **Connect** beside the one to connect,
  or **Install on another account**. Accounts another Consola workspace has
  connected are listed under them as "Connected to another workspace" (never
  which one), and not offered.
- If another Consola workspace has connected every such account, the page
  says so, names them, and offers **Install on another account**. An
  installation belongs to one workspace: to move it here, disconnect it from
  the other workspace first.
- If you own none (or this workspace holds every one already), you go on to
  the app's install page, and GitHub sends you back connected once you install
  it on an account.

Connect never sends you to an existing installation's settings on GitHub to
save: GitHub would not send you back. It redirects after an installation is
changed only to a Setup URL with "Redirect on update" ticked, and an app that
requests user authorization during installation, as Consola's must, cannot
have a Setup URL ([GitHub Docs: About the setup URL](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url)).
Change which repositories an installation covers on GitHub, from the page's
"Choose repositories" link, once it is connected. Disconnecting removes
Consola's record only; the app stays installed on GitHub until you uninstall
it there, which the page links to.

To try the existing-installation path locally: install the development app on
your account from `github.com/apps/<slug>` directly (Consola records nothing
for it), then press Connect in Settings → Connections. GitHub signs you in and
sends you back to the page, which offers that account.

Every token the API mints for a workspace's work is recorded
(`github_token_mint`), never the token itself. Minting needs the app's
Contents read and write and Pull requests read and write (above); a purpose
the app lacks a permission for is refused by GitHub.

## Receive GitHub's webhooks

GitHub sends the App's webhooks (a pull request opened, a push) to one public
address. In development a Cloudflare tunnel brings them to the API on this
machine; nothing is deployed. The API checks each delivery's signature, finds
the workspace that holds the event's installation and records the event once
for that workspace, in its `github_event` table. A `pull_request` event
recorded for the first time starts the agent runs the workspace's factories'
teams fire (`AGENTS.md`, "Agent runs").

1. **Make the secret.** Once, and keep it in `apps/cloud-api/.env` only:

   ```bash
   openssl rand -hex 32
   ```

   Put the line it prints after `GITHUB_WEBHOOK_SECRET=` in `.env`, and
   restart `pnpm dev:cloud`. A secret shorter than 32 characters stops the API
   from starting; with none, every delivery is refused (503).

2. **Start the tunnel**, in a terminal of its own:

   ```bash
   pnpm --filter @consola/cloud-api webhooks:tunnel
   ```

   It runs `cloudflared` (`brew install cloudflared`) to where the API listens
   (`API_HOST`, `PORT`) and prints the webhook URL to set: the tunnel's address
   plus `/api/github/webhooks`. By default it is a quick tunnel, which needs no
   Cloudflare account and gets a new `*.trycloudflare.com` address each time
   it starts, so the URL is set again after every start. For an address that
   stays put, make a named tunnel on a domain of yours (`cloudflared tunnel
   login`, `cloudflared tunnel create <name>`, `cloudflared tunnel route dns
   <name> <hostname>`) and set `CLOUDFLARE_TUNNEL_NAME=<name>` and
   `CLOUDFLARE_TUNNEL_HOSTNAME=<hostname>` in `.env`: the script then runs it
   and prints `https://<hostname>/api/github/webhooks`. Ctrl+C stops it.

3. **Set it on the App** (GitHub, Settings, Developer settings, GitHub Apps,
   your app, General, Webhook): **Active** on, **Webhook URL** the address the
   script printed, **Secret** the same value as `GITHUB_WEBHOOK_SECRET`. Then,
   under Permissions & events, subscribe to the events you want: Pull request
   and Push to begin with. GitHub sends a `ping` at once, which the API
   answers.

4. **Try it.** Open a pull request on a repository the connected installation
   covers. The API logs one line for the delivery and keeps the event in
   `github_event`. The App's Advanced page lists every delivery with the
   API's answer, and Redeliver sends one again.

What the API answers GitHub:

| Answer | When |
| --- | --- |
| 201 `{"result":"recorded"}` | the event was recorded for the workspace that holds its installation |
| 200 `{"result":"pong"}` | GitHub's ping |
| 400 `invalid_delivery` | signed, but a header or the body is not what GitHub sends |
| 401 `bad_signature` | no signature, or not one made with the secret over this body |
| 409 `duplicate_delivery` | the workspace had this delivery already (a Redeliver after a success, or a replay) |
| 413 `too_large` | over the 25 MB GitHub sends at most |
| 422 `unknown_installation`, `no_installation` | the event came through an installation no workspace holds (installed on GitHub, but not connected from Consola), or none: dropped and logged |
| 503 `webhooks_not_configured`, `unavailable` | no `GITHUB_WEBHOOK_SECRET`, or the database did not answer: Redeliver once it does |

An error's body is `{"error":"<code>"}`.

To send a real pull request's event without GitHub, from a connected
installation's repository:

```bash
node apps/cloud-api/scripts/deliver-pull-request-event.mjs \
  --repository <owner/name> --number <n> --installation <id>
```

It reads the pull request with your `gh`, signs GitHub's `pull_request` body
with `GITHUB_WEBHOOK_SECRET` as GitHub does, posts it to
`/api/github/webhooks` with a fresh delivery id and prints the answer. The
installation is the one you connected, by its id on GitHub (the number at the
end of its settings page's address). `--pull-request-json <file>` reads the
pull request, or a whole payload GitHub sent, from a file instead of `gh`;
`--action`, `--api-url` and `--env` are in `AGENTS.md`, "Agent runs".

## Connect a factory to Slack

Each factory has a Slack app of its own, with its own name and `@handle`
("Cloud · Design: Slack as a Connection (CON-144)",
https://linear.app/consola/document/cloud-design-slack-as-a-connection-con-144-b235f62bdf94).
A workspace's owners and admins set it up from the factory's settings; every
member who sees the factory sees where it stands. Slack calls the API at two
addresses, both on Slack's public address: the factory's events
(`/api/slack/events/<factory id>`) and the redirect after "Add to Slack"
(`/api/slack/oauth/callback`).

1. **The key.** Slack is off until `CONNECTION_SECRETS_KEY` is set ("The
   connection secrets key", below): the API seals each app's client secret,
   signing secret and bot token with it.

2. **The tunnel.** Slack has to reach the API, which `localhost` is not. Start
   the tunnel ("Receive GitHub's webhooks", step 2), which prints Slack's two
   URLs too:

   ```bash
   pnpm --filter @consola/cloud-api webhooks:tunnel
   ```

   Put its address in `.env` as `SLACK_PUBLIC_URL=https://<tunnel address>`
   and restart `pnpm dev:cloud`. Every factory's manifest names that address.
   Without it, the manifest names `PUBLIC_URL`, which is right once the API
   is served on the web app's own public address. A quick tunnel's address is
   new each time it starts, so an app made from an older one needs its
   Request URL (Event Subscriptions) and Redirect URL (OAuth & Permissions)
   set again in Slack, as the script says; a named tunnel keeps its address.

3. **Create the app in Slack.** In the factory's settings, under Slack, the
   button opens Slack's "create an app from a manifest" page with the
   factory's manifest filled in (`GET /api/factories/<id>/slack` answers it,
   with the URL). Pick the Slack workspace and press Create. Creating an app
   may need a Slack admin.

4. **Paste the app's credentials.** From the app's Basic Information page,
   App Credentials: the Client ID, the Client Secret and the Signing Secret
   (`PUT /api/factories/<id>/slack/credentials`). The secrets are sealed and
   never shown again.

5. **Add to Slack.** The button sends the browser to Slack's authorise page
   (`POST /api/factories/<id>/slack/install`). Slack sends it back to the
   callback, on the tunnel's address, which needs no session: the state it
   carries is signed for the workspace, the factory and the person, for ten
   minutes. The API exchanges the code for the bot token with the app's own
   credentials, keeps the token sealed, and sends the browser to the
   factory's settings with `?slack=<result>` (`installed`, or why not).

Then invite the bot to the channels it should listen in: `/invite @<handle>`.
A mention of the bot, or a direct message to it, starts a request; in its
thread any reply carries on with it, with no mention needed, and a message
that starts with `(aside)` or `!aside` is left alone. The bot shows that it
works with 👀 on each message it took, which becomes ✅ or ❌ once that turn
is answered.

The manifest declares the app an agent (`features.agent_view`, scope
`assistant:write`), so it also shows Slack's own working status in its
threads, where the Slack workspace's plan allows it, with Slack's Stop
button (event `agent_session_stopped`), which stops the run working in the
thread for a person who may talk to the factory. It also describes the app,
suggests one prompt in a direct message, turns the Tasks tab off and
subscribes to `app_home_opened`, which Slack asks of an agent's app.

A change to the manifest reaches an app already made only by hand. An app
made from an older manifest shows reactions alone, and the factory's
settings show its owners and admins the steps: copy the manifest, replace
the one on the app's App Manifest page in Slack and press Save Changes
(verify the Request URL if Slack asks), then Add to Slack again, which is
what records the new scopes. The settings stop saying so once Slack granted
`assistant:write` (`nativeStatus`).

Disconnect (`DELETE /api/factories/<id>/slack`) revokes the bot token and
forgets everything kept for the app; the app itself stays in Slack until it
is deleted on its page there (`https://api.slack.com/apps/<app id>`).

A person links their Slack account to theirs once. When someone not linked
yet mentions or DMs a factory's bot, the bot sends them, and only them, a
one-time link, `<PUBLIC_URL>/#/slack/link/<token>`, which works once for 15
minutes. They open it signed in, in the workspace it names, and confirm
(`POST /api/slack/link-requests/<token>`); the bot then says "You're linked.
Send your request again." Each person sees and removes their own links
(`GET /api/slack/links`, `DELETE /api/slack/links/<id>`). Consola keeps no
Slack name or email: only the Slack workspace's and user's ids and the
person's.

## Teams, factories and runs

Every route below takes the session cookie, as the web app sends it, and
`x-consola-workspace`, the workspace the page shows. It acts in the session's
active workspace alone, with the person's role read from the workspace's
members on every request: signed out is 401, a header that is missing is 400,
one that names another workspace than the session's active one is 409 (another
tab switched it), and someone not in the workspace is 403.

Every workspace starts with one team, **General**, made with the workspace
itself, with its owner in it. Owners and admins manage teams; a member sees
the teams they are in.

| Route | Does |
| --- | --- |
| `GET /api/teams` | the teams the caller sees, and whether they may manage them (`canManage`) |
| `POST /api/teams` `{"name"}` | make a team, with nobody in it |
| `PATCH /api/teams/{teamId}` `{"name"}` | rename one, General included |
| `DELETE /api/teams/{teamId}` | delete one; General, and a team that owns a factory, are never deleted (409) |
| `PUT /api/teams/{teamId}/members/{personId}` | add a member of the workspace, by id |
| `DELETE /api/teams/{teamId}/members/{personId}` | take a person out |

Names are unique in a workspace whatever their case. The tables are `team`
and `team_member`.

A factory belongs to a team, and holds the files of an agent team, in the
layout `packages/factory-spec` reads (`factory.yml`,
`agents/<name>/agent.md`, `automations/<name>/automation.md`,
`skills/<name>/…`). Each save is a new version, and every earlier version
stays readable. Owners and admins see every factory; a member sees the
factories of the teams they are in, and a factory they do not see is 404.
Whoever sees a factory may save it and rename it, and may make one for a team
they see or move one there.

| Route | Does |
| --- | --- |
| `GET /api/factories` | the factories the caller sees |
| `POST /api/factories` `{"name","teamId"}` | make a blank factory, owned by the team: its first version holds no files |
| `GET /api/factories/{factoryId}` | the factory, and its latest version with its files |
| `PATCH /api/factories/{factoryId}` `{"name"?,"teamId"?}` | rename it, move it to another team, or both at once |
| `GET /api/factories/{factoryId}/versions/{version}` | one version, an earlier one or the latest |
| `POST /api/factories/{factoryId}/versions` `{"baseVersion","files"}` | save the files as the next version |

A save is refused with every problem factory-spec's `checkAgentTeamFiles`
finds, each naming its file (400 `invalid_files`; the old steps format's
files are among them), and when `baseVersion` is no longer the latest
(409 `version_moved`, with the latest). The tables are `factory`,
`factory_version` and `factory_file`.

Runs are the agent runs of each factory: a request handed to an agent of its
team (by default its orchestrator), whose conversation is a cloud session the
API started, by a pull request's event, a message to the factory's Slack bot
or a person's New session in the web app. No route writes a run: the API
records each itself, as its session starts and changes. Who sees a run follows
its factory, as factories do, and a run a person started in the web app is
theirs alone.

| Route | Does |
| --- | --- |
| `GET /api/runs` | the runs the caller sees, newest first, with the counts per phase and the factories and teams the filters offer; filters `phase` (repeatable), `factoryId`, `teamId`, `mine`, `q`; pages by `cursor` and `limit` |
| `GET /api/runs/{runId}` | one run: the agent that takes its first turn, its request, the session holding its conversation, and its team's agents as the version it started from defines them |

The table is `run`. Migration `0015_runs_without_steps` dropped what the
steps engine left (its approvals, steps and the automation runs a request
started); every agent run stayed.

## Demo data

To see the pages with something in them, seed demo agent runs into every
workspace there is, with the API stopped (PGlite takes one process per
folder):

```bash
pnpm --filter @consola/cloud-api db:seed
```

It writes only to a local PGlite folder (`DATABASE_URL=pglite:<folder>`) and
refuses while anything listens on `PORT` on this machine's loopback or on
`API_HOST`. Each workspace's first team gets the code review team's factory,
with three agent runs of it: one that finished, one that failed because no
runner was online, and one a person stopped while it started. None claims a
conversation: a finished one's record is not seeded, and the other two never
ran. Seeding again records nothing new.

## The runner and session passes

Consola's runners (`consola-runner`, `apps/runner`) serve every workspace
through the shared pool. A runner asks the API for work over HTTPS
(`GET /api/runner/work`, a long poll), claims each session people start, runs
it in a sandbox and renews its lease while it does (`apps/cloud-api/AGENTS.md`,
"The runner pool"). A runner holds no workspace's credential: each claim brings
the session's model key, the workspace's own, which an owner or admin enters in
Settings › Model keys, and, for a session on a repository, a git token the API
mints from the workspace's GitHub installation ("Connect GitHub", above),
narrowed to that one repository for an hour and renewed before it runs out. So
the pool needs the GitHub App, `CONNECTION_SECRETS_KEY` ("The connection
secrets key", below), which seals the model keys, and three variables in
`.env`, all three or none:

| Variable | What it is |
| --- | --- |
| `RUNNER_SECRET` | The pool's token, which every runner presents (`Authorization: Bearer`), at least 32 printable characters with no spaces: `openssl rand -base64 32`. The runner's `CONSOLA_RUNNER_SECRET` (`apps/runner/.env`) holds the same value. |
| `PASS_PRIVATE_KEY` | The API's own Ed25519 private key, as a JSON Web Key on one line, which signs session passes: `pnpm --filter @consola/cloud-api pass-key:generate`. Keep it in `.env` only: anyone who has it can sign passes every session host accepts. |
| `SESSION_SECRETS_KEY` | 32 random bytes in base64 (`pnpm --filter @consola/cloud-api secrets-key:generate`, a key of its own, never `CONNECTION_SECRETS_KEY`'s), which seals what a session's host needs to be reached: a locked sandbox's credential, which a runner reports after each claim: as the session starts, and again when another runner takes it over. Changing it leaves the sessions running then unreachable through the gateway until they end or are taken over; later sessions are sealed under the new key. |

These four tune the pool, each at its default when unset:

| Variable | What it is |
| --- | --- |
| `RUNNER_SECRET_PREVIOUS` | The secret runners used before `RUNNER_SECRET` changed, still admitted while they move to the new one. The same rules as `RUNNER_SECRET`, and never the same value as it, `GATEWAY_SECRET` or `RELAY_SECRET`. |
| `SHARED_POOL_MAX_SESSIONS` | How many sessions of one workspace the pool runs at once: a whole number, 1 to 100 (default 5). |
| `SHARED_POOL_START_WAIT_MINUTES` | How long a session waits for a runner before it fails: a whole number, 1 to 120 (default 15). |
| `RUNNER_LEASE_SECONDS` | How long a runner holds a session without renewing it: a whole number, 6 to 600 (default 90). Shorter only for tests. |

With none of the three set, the API still starts: no runner is admitted, and
starting a session answers 503 `no_runner`. With some but not all, a key that
is no Ed25519 private key, or the three without `CONNECTION_SECRETS_KEY`, the
API refuses to start, naming each problem. So does a `RUNNER_WORKSPACE_ID`
left in `.env` from an older setup: the pool serves every workspace, so remove
it. Neither the secret nor the key is ever logged. After setting them, start
`pnpm dev:cloud` again.

Run a runner on this machine with `pnpm dev:cloud:all`, which starts one once
the API answers, or by hand from the repository root:

```bash
pnpm exec turbo run build --filter=@consola/runner^...
node --env-file=apps/runner/.env apps/runner/src/main.ts --api-url http://127.0.0.1:3100
```

`apps/runner/.env` holds `CONSOLA_RUNNER_SECRET`, `E2B_API_KEY` and,
optionally, `CONSOLA_SESSION_TEMPLATE` (its `.env.example`), and nothing of a
workspace's: a `GIT_TOKEN`, `GH_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or
`CONSOLA_RUNNER_REPOSITORIES` left there is named on its stderr and never read.
It names itself unless `--runner-id` says, and logs one line as it starts:
`runner <id> takes up to 10 sessions (claude, codex) on template consola-session
from http://127.0.0.1:3100`. A session's sandbox reads its git token from a file
the runner writes, so the `consola-session` template must be built from this
repository's host first (`packages/host/sandbox-template/README.md`).
`packages/host/AGENTS.md` ("Local cloud session demo") walks through a session
end to end. Each claim carries the public half of the pass key, which the
session's host checks passes with.

A person asks for a pass to their own running session with
`POST /api/cloud-sessions/<id>/pass`, signed in, and gets
`{ "pass": "…", "hostUrl": "https://…", "via": "gateway", "expiresAt": <seconds> }`,
never cached (`Cache-Control: no-store`). `via` says where `hostUrl` leads:
`gateway`, the session gateway's address for the session, or `host`, the
host's own, when no gateway is configured. The pass lasts five minutes; the page asks
for another. Any session that is not theirs, or not running, is 404.

## The session gateway

The browser reaches a session's host through the session gateway
(`apps/session-gateway`, its `README.md`), each session at an address of its
own, so a sandbox's ports stay locked and the browser never sees its address.
Two variables in `.env`, both or neither:

| Variable | What it is |
| --- | --- |
| `GATEWAY_SECRET` | What the gateway presents to the API's gateway routes, at least 32 printable characters with no spaces: `openssl rand -base64 32`. The gateway's `GATEWAY_SECRET` holds the same value; it also signs each session's address. |
| `SESSION_GATEWAY_URL` | Where a session is reached on the gateway, with `{session}` as the first label of its host: `http://{session}.sessions.localhost:3200` here, which every browser sends to this machine with no DNS. |
| `APP_DOCUMENTS_URL` | Optional, beside both: where the gateway serves an ended session's saved MCP app documents, each session's on an origin of its own, under another host than `SESSION_GATEWAY_URL`'s: `http://{session}.apps.localhost:3200` here. Unset, a stored conversation's apps are plain rows. In production, a registrable domain of its own, so no cookie of the web app's domain ever reaches it. |
| `SANDBOX_LINKS_URL` | Optional, beside both: where the gateway serves a session's sandbox links (a server the agent runs in the sandbox, which it asked a link for), each on an origin of its own (`<session id>-<port>`), with `{link}` as the first label of its host, under another host than `SESSION_GATEWAY_URL`'s and `APP_DOCUMENTS_URL`'s: `http://{link}.links.localhost:3200` here. Unset, no link is offered. In production it must be a registrable domain of its own, or a Public Suffix List entry, never one site with the web app or the API (a link's page can set cookies for its parent domain). Safari takes no `Secure` cookie on `http://localhost`, so open links in another browser locally. |
| `RESEND_API_KEY` | Resend's API key, which sends the invitations' email and the sign-in codes. Set it with `EMAIL_FROM`, both or neither; with neither, no email is sent, and nobody signs in with a code. |
| `EMAIL_FROM` | The sender of those emails, an address Resend has verified: `Consola <invites@example.com>`. |

With both, a pass's `hostUrl` and every session's answer name its gateway
address (`http://<id>-<tag>.sessions.localhost:3200`), and
`pnpm dev:cloud:all` starts the gateway beside the API. With neither, a pass
names the sandbox's own address, which a browser reaches only while sandboxes
have public ports, or on this machine. The gateway asks the API where a
session's host is (`GET /api/gateway/sessions/<id>/route`), whether its
sockets may stay open (`POST /api/gateway/sockets/check`) and, with
`APP_DOCUMENTS_URL`, an ended session's saved app document for a person
(`GET /api/gateway/sessions/<id>/app-documents/<attachment id>`) and, with
`SANDBOX_LINKS_URL`, where a sandbox link's traffic goes for a person
(`GET /api/gateway/sessions/<id>/links/<port>`), all with that secret; `LOCAL_SANDBOXES=true` lets it reach sandboxes on this machine.
`pnpm dev:cloud:all` hands the gateway `APP_DOCUMENTS_URL` and `PUBLIC_URL` (as
`WEB_URL`, the one page that may frame a document) when `.env` sets the first.

## The connection secrets key

The API seals the secrets it keeps for its connections (a factory's Slack
app's client secret, signing secret and bot token) and each workspace's model
keys (Settings › Model keys, which the shared pool hands its runners) with
AES-256-GCM under `CONNECTION_SECRETS_KEY`, 32 random bytes in base64:

```bash
pnpm --filter @consola/cloud-api secrets-key:generate
```

Put the line it prints in `.env` as `CONNECTION_SECRETS_KEY=<it>`, and start
`pnpm dev:cloud` again. With none, Slack is off: every Slack route answers 503
`slack_not_configured`, and no model key can be saved; with the runner's three
variables set, the API refuses to start, since the shared pool needs it ("The
runner and session passes", above). A key that is not 32 bytes in base64 stops
the API from starting. The key is never logged. A sealed secret opens only with
the key that sealed it, so a new key means setting each factory's Slack app up
again, and entering each workspace's model keys again.

## Connect an MCP server by signing in

An owner or admin can connect a remote MCP server by signing in to it (OAuth) rather than with an
API key (Customize › MCPs, "Sign in at …"). The connection then acts as that person in the service,
for every run of the agents granted it, and the page says so before they leave. It needs:

1. **The relay and the key.** Every request of a sign-in (discovery, registration, the code's
   exchange, each refresh, revocation) goes out through the relay's internal door, so the relay's
   three settings and `CONNECTION_SECRETS_KEY` must be set (above, and "The relay" in
   `AGENTS.md`). With either missing, sign-in is off and only API keys work.
2. **The callback.** The service sends the person back to
   `<PUBLIC_URL>/api/mcp-connections/oauth/callback`, on the web app's own origin, which passes
   `/api` to the API. A service that keeps a list of redirect URIs for a client needs that one.
3. **A client.** Consola tells the service who it is in this order:
   - its Client ID Metadata Document, `<PUBLIC_URL>/api/mcp-connections/oauth/client-metadata.json`,
     where the service takes one, served only where `PUBLIC_URL` is https at a public host (never in
     local development, which no service can fetch);
   - a client registered by hand at that service's authorization server, in `MCP_OAUTH_CLIENTS`
     (`.env.example`), bound to the issuer its metadata names, so its secret goes to that issuer and
     no other;
   - a client the service registers on the spot (dynamic client registration), one per sign-in.

   A service that takes none of them offers no sign-in, and the dialog says why.

In development, a stub authorization server on loopback needs `RELAY_ALLOW_LOOPBACK=true` in both
the API's and the relay's environment. No test reaches a real service.

## Deploy order

Deploy the relay first, then the API, then the web app: an older relay refuses every resolve that
holds a field it does not know (`auth`), so an API deployed first would cut every run off from its
servers, and the web app asks for routes and fields only the new API has
(`apps/relay/AGENTS.md`, "Before deploying"). Until the web app follows, a page still open on the old
one cannot change who a connection acts as, edit it or sign in to it: the API needs the
`credentialVersion` the page was shown, and the old page sends none. Nothing is changed; a reload
after the deploy puts it right.

## The shared packages

The API imports two of the workspace's packages from their builds:
`@consola/runner-protocol` (`packages/runner-protocol`), what the API and its
runners say to each other, and `@consola/factory-spec`
(`packages/factory-spec`), the factory files' schema. `pnpm dev:cloud` and
`pnpm test` build them first. A `pnpm --filter @consola/cloud-api …` command
does not, so build them before the first such command, and again after
changing one:

```bash
pnpm --filter @consola/runner-protocol build
pnpm --filter @consola/factory-spec build
```

## A real Postgres

```bash
docker compose up -d postgres
```

Then set `DATABASE_URL=postgres://consola:consola@localhost:5432/consola_cloud`
in `apps/cloud-api/.env` (the compose file is `compose.yaml` at the repository
root). Name the service: `docker compose up` alone builds and starts the
whole cloud ("Run the whole cloud with Docker", above).

`consola` is the password with no root `.env`. Once `tools/compose-env.mjs`
has written one, the password is its `POSTGRES_PASSWORD`, made at random: put
that in the URL instead. A random one matters because the API hides its
database's password from every log line, so a word would be hidden wherever
it appears (`@consola/cloud-api` logged as `@[redacted]/cloud-api`).

Postgres takes the password only as its volume is first made, and a volume
keeps the one it was made with. To change it on a volume that has data, set
it in Postgres, then in `.env`, and restart the API:

```bash
docker compose exec postgres psql -U consola -d consola_cloud -c "ALTER USER consola PASSWORD '<new>'"
```

Or start over with `docker compose down -v`, which deletes the database.

## The schema

Accounts' tables are Better Auth's, generated; company's are in
`src/company/adapters/persistence/tables.ts` and `gitHubTables.ts`. After
changing the auth configuration, regenerate the auth tables; after any schema
change, write the migration:

```bash
pnpm --filter @consola/cloud-api auth:generate
pnpm --filter @consola/cloud-api db:generate --name <what>
```

Migrations apply when the API starts. `src/rules.test.ts` checks every table
against the two rules (`AGENTS.md`, "The two rules").

## Tests and types

```bash
pnpm --filter @consola/cloud-api test
pnpm --filter @consola/cloud-api typecheck
```

The tests run on PGlite, and sign people in without Google, GitHub or Resend.

CI runs the HTTP suites again on Postgres 18 (`AGENTS.md`, "Tests"). To run them
so here, start a throwaway Postgres of your own, never compose's, and name it in
`TEST_DATABASE_URL` for that command alone:

```bash
docker run --rm -d --name cloud-api-test-pg -p 127.0.0.1:55432:5432 \
  -e POSTGRES_PASSWORD=sprocket-test-only postgres:18
TEST_DATABASE_URL=postgres://postgres:sprocket-test-only@localhost:55432/postgres \
  pnpm --filter @consola/cloud-api test:postgres
docker rm -f cloud-api-test-pg
```
