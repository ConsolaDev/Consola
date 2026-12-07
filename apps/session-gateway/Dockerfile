# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# Consola Cloud's session gateway (apps/session-gateway) as a container. Build it from the
# repository's root, naming the commit it is built from:
#
#   docker build -f apps/session-gateway/Dockerfile \
#     --build-arg CONSOLA_COMMIT=$(git rev-parse HEAD) -t consola-session-gateway .
#
# The image holds no secret and no .env: every setting (README.md, .env.example) arrives as an
# environment variable when it runs. It listens on 0.0.0.0:3200 (HOST, PORT), as the node user.
# Node and pnpm are at the versions the repository pins (engines.node, packageManager), and
# tools/docker-images.test.mjs fails when they drift. The root README's "Run the whole cloud with
# Docker" (apps/cloud-api/README.md) runs it beside the rest of the cloud.

# ── The workspace, pruned to the gateway and the workspace packages it needs ──────────────────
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
RUN turbo prune @consola/session-gateway --docker --out-dir /pruned

# ── Build it, then keep only the production dependencies ──────────────────────────────────────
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
      --filter '@consola/session-gateway...'
COPY --from=prune /pruned/full/ ./
RUN pnpm --filter '@consola/session-gateway...' run build \
 && find . -name node_modules -type d -prune -exec rm -rf {} +
# Installed again from nothing, production dependencies alone. The workspace stays laid out as it
# is, rather than `pnpm deploy`ed: @consola/conversation is loaded from its TypeScript source,
# which Node strips the types of only outside node_modules.
RUN --mount=type=cache,id=consola-pnpm-store,target=/pnpm-store \
    pnpm install --prod --frozen-lockfile --ignore-scripts --store-dir /pnpm-store \
      --filter '@consola/session-gateway...'

# ── What runs ─────────────────────────────────────────────────────────────────────────────────
FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
# It runs one program and installs nothing.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --from=build /repo /app
WORKDIR /app/apps/session-gateway
ENV HOST=0.0.0.0 PORT=3200
USER node
EXPOSE 3200
# `GET /healthz` on a host under no session's suffix: 200 while it runs, with no API call.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
ARG CONSOLA_COMMIT
LABEL org.opencontainers.image.title="Consola session gateway" \
      org.opencontainers.image.description="The browser reaches a Consola Cloud session's host only through it." \
      org.opencontainers.image.source="https://github.com/ConsolaDev/Consola" \
      org.opencontainers.image.revision="${CONSOLA_COMMIT}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
