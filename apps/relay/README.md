# Consola relay

A cloud run's agents reach the MCP servers their factory connects only through this service, so
no connection's credential ever enters a sandbox. A sandbox holds only its run's tokens (one per agent) for the
relay; the relay asks the API what that token reaches and with which credential, adds the
credential to each call on its way out, lists and admits only the tools the run was given, and
reports every call. Every connection it makes goes through one guard: https only, public
addresses only, no redirects, and a size and a time for every answer. It holds no database and no
keys. `AGENTS.md` says how it works and the rules its code keeps.

It listens on two ports: the run door (3300, on `HOST`), for sandboxes, and the internal door
(3301, on `INTERNAL_HOST`, loopback unless set), for the API alone, which a firewall keeps closed
to the internet.

## Run it locally

With the local cloud, `pnpm dev:cloud:all` starts the relay when `apps/cloud-api/.env` sets all three
of `RELAY_SECRET` (`openssl rand -base64 32`, never the gateway's or the runner's), `RELAY_URL`
(`https://relay-dev.consola.dev`, the development tunnel's hostname) and `RELAY_INTERNAL_URL`
(`http://127.0.0.1:3301`); otherwise it prints one line saying what to set. It passes the relay its
secret, the API's address and both ports from that file, so the relay needs no `.env` of its own.
`--no-relay` leaves it out.

To run it alone, copy `.env.example` to `.env`, set `RELAY_SECRET` to the API's (`apps/cloud-api/.env`), then:

```bash
pnpm --filter @consola/relay dev     # tsx watch, restarting on every edit
```

The API reaches the internal door at its `RELAY_INTERNAL_URL` (`http://127.0.0.1:3301`), and a
sandbox the run door at `RELAY_URL` (the development tunnel's `https://relay-dev.consola.dev`).
`RELAY_ALLOW_LOOPBACK=true` lets the relay reach a stub MCP server on this machine over `http`.

## Check it

```bash
pnpm --filter @consola/relay test           # stub servers on loopback; no test reaches the network
pnpm --filter @consola/relay typecheck
pnpm --filter @consola/relay api:generate   # after a change to cloud-api's openapi.json
```

## Run it in a container

`Dockerfile` builds its image from the repository's root, and the root's `compose.yaml` runs it
beside the rest of the cloud: `apps/cloud-api/README.md`, "Run the whole cloud with Docker". The
image's run door listens on `0.0.0.0:3300`; its internal door stays on `127.0.0.1:3301` unless
`INTERNAL_HOST` says otherwise. `compose.yaml` sets it, so the API's container reaches that door,
and publishes its port nowhere. Nothing is deployed from here.
