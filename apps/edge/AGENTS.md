# AGENTS.md

This file guides coding agents working in `apps/edge` (`@consola/edge`),
Consola Cloud's edge. `CLAUDE.md` imports it with `@AGENTS.md`, so Claude Code
reads it too. Paths below are relative to `apps/edge`.

The edge is a Cloudflare Worker: the only way from the internet to the
cloud's services on Cloud Run, and what serves the web app's page. It is not a
container image, and it is deployed by consola-infra's workflow, never from
here.

## What it does with a request

By the request's host, and in this order:

- **The app's host** (`PUBLIC_URL`): `/api` and everything under it goes to
  the API; every other path is the page's files (`ASSETS`), with no fallback
  to `index.html`, since the app's routes are in the hash.
- **The relay's host** (`RELAY_URL`): every path goes to the relay.
- **One label, then the sessions' or the sandbox links' host name**
  (`SESSION_GATEWAY_URL`, `SANDBOX_LINKS_URL`): the gateway, told the host in
  `x-consola-host`, the one header it reads it from. The app's and the
  relay's hosts are one label under the same name, so they are matched first.
  Two labels are not a session: they answer 404.
- **Anything else** answers 404 and reaches nothing.

The page keeps the rules of the web app's container (`apps/cloud-web/Caddyfile`):
its headers on every page and asset (cloud-web's `FRAME_REFUSAL_HEADERS` among
them), an asset under `/assets/` kept for good only once it is there, and
everything else, a missing asset's 404 included, asked about again.
`src/frontDoor.test.ts` reads the Caddyfile and cloud-web's source to hold the
Worker to them, so a rule changed on one side fails until the other follows.

## What a forwarded request carries

- **`X-Forwarded-For` is `CF-Connecting-IP` alone.** The API trusts
  Cloudflare's addresses to name the client, so a caller's own
  `X-Forwarded-For` passed on would let it choose its address. A request with
  no `CF-Connecting-IP` is refused (400) before any token is minted.
- **`X-Serverless-Authorization` is the edge's Google ID token**, and
  `x-consola-host` is the edge's alone: whatever a caller sent of either is
  dropped first. `Authorization`, cookies, `Origin`, the method and the body
  go on untouched: each service checks its own credentials.
- **No other address header, and nothing of Cloudflare's, goes on.** Once
  `CF-Connecting-IP` is read, every incoming `cf-` header is dropped, and so
  are `Forwarded`, `X-Real-IP` and `True-Client-IP`: the gateway passes most
  headers on to a sandbox, whose pages are untrusted code, and no
  caller-written address may survive beside the `X-Forwarded-For` the edge
  sets. The runtime still adds its own `CF-Worker` to the request it sends,
  which no Worker can take out, so the gateway must not trust or pass on a
  `cf-` header either.
- **The target is the origin with the request's path set on it**, never a
  path resolved against the origin: `new URL('//elsewhere/x', origin)` names
  another host, and the ID token would go with it.
- **`redirect: 'manual'` and `cache: 'no-store'`.** A service's redirect (an
  OAuth callback's) reaches the browser as it was sent, and Cloudflare keeps
  nothing a service answers: the API's answers are per person. `no-store`
  bypasses Cloudflare's cache for an origin it does not host, and adds
  `Cache-Control: no-cache` and `Pragma: no-cache` to the request.
- **The answer comes back as it came.** The body streams both ways (the API's
  and the relay's event streams), and returning the service's `101` unchanged
  is what links a WebSocket through: never rebuild that response.
- A service that cannot be reached answers 502, a token that cannot be had
  503, and a setting missing or wrong 500. None of the three says why in its
  body; the log says what failed.

## The settings

`SETTING_NAMES` (`src/settings.ts`) is a contract with the deploy workflow in
consola-infra, which sets each by the same name, and with
`scripts/deploy.mjs`: rename none without changing both. They are read and
checked once per isolate, on its first request; a problem is logged by the
setting's name and what is wrong, never its value, and the Worker answers 500
until a deploy fixes it. `wrangler.jsonc` holds no production value: no
route, account, variable or secret.

## The Google ID token

The organisation forbids service account keys, so the edge has none. It signs
a JWT (ES256) with its own P-256 key, whose public half the workload identity
provider holds by its key id (`EDGE_KEY_ID`); Google's security token service
trades it for an access token, and IAM's `generateIdToken` gives the ID token
of the edge's service account for the services' audience.

- **What Google compares, it gets exactly as written**: the issuer and both
  audiences are never normalised (a slash added breaks the exchange).
- **One token per isolate**, kept until five minutes before it expires.
  Requests that need one while it is minted share that mint. A mint is held
  to the request that started it with `ctx.waitUntil`, so a client that
  leaves does not cancel a mint others wait on, and each call to Google has a
  timeout, so a mint always settles. A failed mint is not kept: the next
  request tries again.
- **A new key is published before it is used.** Rotating the key means
  adding its public half to the provider's keys under a new key id, then
  deploying the edge with the new key and `EDGE_KEY_ID`, then removing the
  old public half.

## Logging: the one exception

The cloud services log through `@consola/logging`, and the edge cannot: pino
writes through a file descriptor, and its tracing is OpenTelemetry's Node SDK
loaded with `node --import`, neither of which a Worker has. The edge logs one
JSON line per event on the console (`src/log.ts`), which Workers Logs keeps,
under the same rule: a field is an id, a kind or a count, never a header, a
body, a token or a URL. An error is logged by its class, never its message (a
failed fetch's names the address).

Workers Logs keeps those lines alone. Its invocation logs record each
request's URL and headers, and its traces each fetch's URL: an invite's or a
Slack link's token travels in a path, an OAuth code in a query, and a
session's cookie in a header. `wrangler.jsonc` turns both off; leave them off.

## Boundaries

`src/boundary.test.ts` keeps the Worker's source importing nothing but its own
files: no package and no `node:` builtin reaches the bundle. Node's types are
in the program for the tests, so it also refuses Node's globals. Only
`index.ts` refers to `fetch` and `Date`, and only `log.ts` to the console:
`edge.ts` is handed them, and the tests drive every route with the fakes in
`src/testing/`. A WebSocket is tested as far as Node goes (the upgrade's
headers go on, and the answer comes back as the same object); that the
runtime links the sockets is checked by hand, with `wrangler dev` and a local
service.

## Building and deploying

- **`build` is wrangler's dry run**, which bundles the Worker into `dist/`
  and reads the web app's built page from `../cloud-web/dist`. Turborepo
  builds cloud-web first because it is a devDependency here; that link is
  also what makes a change to cloud-web check the edge.
- **The page names the commit it is built from** (AGPL §13). A build handed
  `CONSOLA_COMMIT` stamps it, and refuses one that is not a whole commit id;
  Turborepo passes it on only because `apps/cloud-web/turbo.json` declares it.
- **`deploy` (`scripts/deploy.mjs`) refuses before uploading anything** when a
  credential, a setting or `EDGE_ROUTES` is missing or malformed. It checks
  the settings with the Worker's own `readSettings` and key import (Node runs
  `src/` with its types stripped, so keep that source to erasable syntax).
- **One version carries everything**: the variables and routes in a
  configuration written beside a secrets file (`--secrets-file`), in a
  private temporary folder removed however the deploy ends. The key is never
  on a command line, in wrangler's environment (which would override the
  file) or in a log. `secrets.required` makes wrangler refuse a version
  without it.
- **`compatibility_date` is the newest the pinned wrangler's workerd knows**,
  so a dry run and production agree. Move it with wrangler, past
  `2024-11-11` at least, where `cache: 'no-store'` became the default.
- pnpm skips workerd's install script (`pnpm-workspace.yaml`, `allowBuilds`):
  the build and the deploy only bundle, and `wrangler dev` still runs the
  binary its optional dependency installs.
