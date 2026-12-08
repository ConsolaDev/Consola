# Consola session gateway

The browser reaches a cloud session's host only through this service: each running session at
an address of its own, `<session id>-<tag>.sessions.<domain>`. It checks every request's pass
itself, asks the API where the session's host is (with its own secret), forwards HTTP and relays
the chat's WebSocket with the headers the sandbox needs, and every few seconds asks the API
whether the sockets it holds may stay open. It is deployed apart from the API, so an API deploy
never drops an open chat. `AGENTS.md` says how it works and the rules its code keeps.

## Run it locally

With the whole local cloud (`pnpm dev:cloud:all`), the gateway starts with the API, the web app
and the runner, once `apps/cloud-api/.env` sets both of:

```bash
# apps/cloud-api/.env
GATEWAY_SECRET=...            # openssl rand -base64 32
SESSION_GATEWAY_URL=http://{session}.sessions.localhost:3200
```

`dev:cloud:all` hands the gateway that secret, that address, the API's address and the public half
of the API's `PASS_PRIVATE_KEY`, so it needs no `.env` of its own. Every chat then reaches its
host at `http://<session id>-<tag>.sessions.localhost:3200`, which every browser sends to this
machine with no DNS, and a session's pass names that address, never the sandbox's.

To draw an ended conversation's MCP apps, also set where their saved documents are served, each
session's on an origin of its own:

```bash
# apps/cloud-api/.env
APP_DOCUMENTS_URL=http://{session}.apps.localhost:3200
```

`dev:cloud:all` then hands the gateway `APP_DOCUMENTS_URL` and the API's `PUBLIC_URL` (as
`WEB_URL`, the one page that may frame a document), and a stored conversation's apps load from
`http://<session id>-<tag>.apps.localhost:3200`.

To open the servers an agent runs in its sandbox (a dev server, a preview) from a sandbox link's
card, also set where links are served, each on an origin of its own:

```bash
# apps/cloud-api/.env
SANDBOX_LINKS_URL=http://{link}.links.localhost:3200
```

`dev:cloud:all` then hands the gateway `SANDBOX_LINKS_URL` and the API's `PUBLIC_URL` (as
`WEB_URL`, where a visit with no cookie is sent to be granted one), and a link opens at
`http://<session id>-<port>.links.localhost:3200`. Open it in Chrome or Firefox: Safari takes no
`Secure` cookie on `http://localhost`, so the gateway's cookie never sticks there. In production
the links' host must be a registrable domain of its own, or a name on the Public Suffix List,
never one site with the web app or the API (`AGENTS.md`, "How a sandbox link goes").

To run it on its own, copy `.env.example` to `.env`, fill it in (the same `GATEWAY_SECRET` and
`SESSION_GATEWAY_URL` as the API's, `PASS_PUBLIC_KEY` from
`pnpm --filter @consola/session-gateway pass-key:public`), then:

```bash
pnpm --filter @consola/session-gateway dev     # tsx watch, restarting on every edit
```

With no gateway configured on the API, passes name each sandbox's own address, which a browser
reaches only while the runner creates sandboxes with public ports, or on this machine.

## Check it

```bash
pnpm --filter @consola/session-gateway setup:browser   # once: Chromium, for the app document's browser test
pnpm --filter @consola/session-gateway test        # real servers on port 0, a stand-in host and API
pnpm --filter @consola/session-gateway typecheck
pnpm exec turbo run test --filter=@consola/cloud-session-e2e   # a session end to end through it
```

## Run it in a container

`Dockerfile` builds its image from the repository's root, and the root's `compose.yaml` runs it
beside the rest of the cloud: `apps/cloud-api/README.md`, "Run the whole cloud with Docker". The
image listens on `0.0.0.0:3200` and answers `GET /healthz`. Nothing is deployed from here: where
it runs in production (a Node service, or a Cloudflare Worker after a spike) is CON-105's open
question.
