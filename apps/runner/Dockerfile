# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# A pool runner, `consola-runner` (apps/runner), as a container. Build it from the
# repository's root, naming the commit it is built from:
#
#   docker build -f apps/runner/Dockerfile \
#     --build-arg CONSOLA_COMMIT=$(git rev-parse HEAD) -t consola-runner .
#
# and run it with its flags, as the bin takes them (AGENTS.md, "The command"):
#
#   docker run --env CONSOLA_RUNNER_SECRET --env E2B_API_KEY consola-runner --api-url https://…
#
# The image holds no secret and no .env: CONSOLA_RUNNER_SECRET, E2B_API_KEY and, optionally,
# CONSOLA_SESSION_TEMPLATE arrive as environment variables when it runs. It runs as the node user,
# straight from its TypeScript source, as the bin always does (Node 26 strips the types), and
# loads no agent code. Node and pnpm are at the versions the repository pins (engines.node,
# packageManager), and tools/docker-images.test.mjs fails when they drift.

# ── The workspace, pruned to the runner and the workspace packages it needs ───────────────────
FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS prune
# Turborepo and pnpm at the repository's pins, every tarball checked against its sha512 in
# tools/image-tools/package-lock.json: npm ci refuses one that differs.
COPY tools/image-tools/package.json tools/image-tools/package-lock.json /image-tools/
RUN npm ci --prefix /image-tools --no-audit --no-fund --no-update-notifier
ENV PATH=/image-tools/node_modules/.bin:$PATH
# The commit goes into the image's labels, so a build that names none, or not a whole one, stops.
ARG CONSOLA_COMMIT
RUN case "$CONSOLA_COMMIT" in *[!0-9a-f]*|'') false ;; esac && [ "${#CONSOLA_COMMIT}" -eq 40 ] \
 || { echo 'CONSOLA_COMMIT must be the full id of the commit the image is built from: --build-arg CONSOLA_COMMIT=$(git rev-parse HEAD)' >&2; exit 1; }
WORKDIR /repo
COPY . .
RUN turbo prune @consola/runner --docker --out-dir /pruned

# ── Build what it loads, then keep only the production dependencies ───────────────────────────
FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS build
# Turborepo and pnpm at the repository's pins, every tarball checked against its sha512 in
# tools/image-tools/package-lock.json: npm ci refuses one that differs.
COPY tools/image-tools/package.json tools/image-tools/package-lock.json /image-tools/
RUN npm ci --prefix /image-tools --no-audit --no-fund --no-update-notifier
ENV PATH=/image-tools/node_modules/.bin:$PATH
WORKDIR /repo
# The manifests and the lockfile first, so a change to the source alone installs nothing again.
COPY --from=prune /pruned/json/ ./
RUN --mount=type=cache,id=consola-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm-store \
      --filter '@consola/runner...'
COPY --from=prune /pruned/full/ ./
# The runner has no build of its own; the protocol and the sandbox interface it imports do.
RUN pnpm --filter '@consola/runner...' run build \
 && find . -name node_modules -type d -prune -exec rm -rf {} +
# Installed again from nothing, production dependencies alone.
RUN --mount=type=cache,id=consola-pnpm-store,target=/pnpm-store \
    pnpm install --prod --frozen-lockfile --ignore-scripts --store-dir /pnpm-store \
      --filter '@consola/runner...'

# ── What runs ─────────────────────────────────────────────────────────────────────────────────
FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
# It runs one program and installs nothing.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --from=build /repo /app
WORKDIR /app/apps/runner
USER node
# No health check: the runner serves nothing. It exits 0 on SIGTERM once it has left its sessions
# for another runner to take over, and 1, saying why on stderr, when it cannot start.
ENTRYPOINT ["node", "src/main.ts"]
ARG CONSOLA_COMMIT
LABEL org.opencontainers.image.title="Consola runner" \
      org.opencontainers.image.description="A Consola Cloud pool runner: it runs each cloud session it claims in a sandbox of its own." \
      org.opencontainers.image.source="https://github.com/ConsolaDev/Consola" \
      org.opencontainers.image.revision="${CONSOLA_COMMIT}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
