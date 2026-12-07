# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# Consola Cloud's API (apps/cloud-api) as a container. Build it from the repository's root, naming
# the commit it is built from:
#
#   docker build -f apps/cloud-api/Dockerfile \
#     --build-arg CONSOLA_COMMIT=$(git rev-parse HEAD) -t consola-cloud-api .
#
# The image holds no secret and no .env: every setting (README.md, .env.example) arrives as an
# environment variable when it runs. In a container the data is Postgres
# (DATABASE_URL=postgres://…), never PGlite, and the migrations apply as it starts. It listens on
# 0.0.0.0:3100 (API_HOST, PORT), as the node user, so TRUSTED_PROXIES must name the proxy in front
# of it, and nothing else may reach that port (README.md, "Run"). Node and pnpm are at the versions
# the repository pins (engines.node, packageManager), and tools/docker-images.test.mjs fails when
# they drift. README.md, "Run the whole cloud with Docker", runs it beside the rest of the cloud.

# ── The workspace, pruned to the API and the workspace packages it needs ──────────────────────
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
RUN turbo prune @consola/cloud-api --docker --out-dir /pruned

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
      --filter '@consola/cloud-api...'
COPY --from=prune /pruned/full/ ./
RUN pnpm --filter '@consola/cloud-api...' run build \
 && find . -name node_modules -type d -prune -exec rm -rf {} +
# Installed again from nothing, production dependencies alone.
RUN --mount=type=cache,id=consola-pnpm-store,target=/pnpm-store \
    pnpm install --prod --frozen-lockfile --ignore-scripts --store-dir /pnpm-store \
      --filter '@consola/cloud-api...'

# ── What runs ─────────────────────────────────────────────────────────────────────────────────
FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
# It runs one program and installs nothing.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
# dist/ with the migrations (drizzle/) beside it, where dist/persistence/database.js reads them.
COPY --from=build /repo /app
WORKDIR /app/apps/cloud-api
ENV API_HOST=0.0.0.0 PORT=3100
USER node
EXPOSE 3100
# `GET /api/health`: 200 once the API reaches its database, 503 while it does not.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
ARG CONSOLA_COMMIT
LABEL org.opencontainers.image.title="Consola Cloud API" \
      org.opencontainers.image.description="Consola Cloud's API: sign-in and workspaces, and what each workspace holds." \
      org.opencontainers.image.source="https://github.com/ConsolaDev/Consola" \
      org.opencontainers.image.revision="${CONSOLA_COMMIT}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
