# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# Consola Cloud's web app (apps/cloud-web) as a container: the built page behind Caddy, which hands
# /api to cloud-api on the same origin (Caddyfile, beside this file). Build it from the
# repository's root, naming the commit it is built from:
#
#   docker build -f apps/cloud-web/Dockerfile \
#     --build-arg CONSOLA_COMMIT=$(git rev-parse HEAD) -t consola-cloud-web .
#
# The commit is the one the page's source link names (AGPL §13), so a build that names none, or
# not a whole one, stops: a Docker build has no .git to ask. Build from a commit whose source is
# public, with nothing changed beside it. The image holds no secret; it listens on 8080 (PORT), as
# a user of its own. Node and pnpm are at the versions the repository pins (engines.node,
# packageManager), and tools/docker-images.test.mjs fails when they drift.
# apps/cloud-api/README.md, "Run the whole cloud with Docker", runs it beside the rest of the cloud.

# ── The workspace, pruned to the web app and the workspace packages it bundles ────────────────
FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS prune
# Turborepo and pnpm at the repository's pins, every tarball checked against its sha512 in
# tools/image-tools/package-lock.json: npm ci refuses one that differs.
COPY tools/image-tools/package.json tools/image-tools/package-lock.json /image-tools/
RUN npm ci --prefix /image-tools --no-audit --no-fund --no-update-notifier
ENV PATH=/image-tools/node_modules/.bin:$PATH
ARG CONSOLA_COMMIT
RUN case "$CONSOLA_COMMIT" in *[!0-9a-f]*|'') false ;; esac && [ "${#CONSOLA_COMMIT}" -eq 40 ] \
 || { echo 'CONSOLA_COMMIT must be the full id of the commit the image is built from: --build-arg CONSOLA_COMMIT=$(git rev-parse HEAD)' >&2; exit 1; }
WORKDIR /repo
COPY . .
RUN turbo prune @consola/cloud-web --docker --out-dir /pruned

# ── Build the page ────────────────────────────────────────────────────────────────────────────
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
      --filter '@consola/cloud-web...'
COPY --from=prune /pruned/full/ ./
# Two files of the root's that no package holds, so the prune leaves them out. The compiler options
# the forks' tsconfig.json extend, which Vite reads as it compiles their source. And where the
# closed-source agent SDKs may go: vite.config.ts runs its guard first, and check:browser-bundle
# reads what the build wrote with it.
COPY tsconfig.base.json ./
COPY tools/closed-source-sdks.mjs tools/closed-source-sdks.d.mts ./tools/
# vite.config.ts stamps the page with CONSOLA_COMMIT (build/commit.ts).
ARG CONSOLA_COMMIT
RUN pnpm --filter '@consola/cloud-web...' run build \
 && pnpm --filter @consola/cloud-web run check:browser-bundle

# ── What runs ─────────────────────────────────────────────────────────────────────────────────
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
RUN addgroup -S web && adduser -S -D -H -G web web && chown -R web:web /config /data
COPY apps/cloud-web/Caddyfile /etc/caddy/Caddyfile
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
COPY --from=build /repo/apps/cloud-web/dist /srv
USER web
EXPOSE 8080
# The page itself; whether the API answers is the API's own health check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8080}/" || exit 1
ARG CONSOLA_COMMIT
LABEL org.opencontainers.image.title="Consola Cloud web app" \
      org.opencontainers.image.description="Consola Cloud's web app, with its API on the same origin." \
      org.opencontainers.image.source="https://github.com/ConsolaDev/Consola" \
      org.opencontainers.image.revision="${CONSOLA_COMMIT}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
