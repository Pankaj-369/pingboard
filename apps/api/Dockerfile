# syntax=docker/dockerfile:1
#
# One image for the API, the worker and the migration step: same code, different command.
#   api:      node dist/server.js   (default)
#   worker:   node dist/worker.js
#   migrate:  node dist/db/migrate.js
# Builds for linux/amd64 and linux/arm64 (Oracle Ampere). Build from the repo root:
#   docker build -f apps/api/Dockerfile -t pingboard-api .
#
# No secrets are baked in: every setting comes from the environment at run time.

ARG NODE_IMAGE=node:22-bookworm-slim

# --- Compile TypeScript ------------------------------------------------------------------
# JavaScript output is the same on every platform, so this stage runs on the build
# machine's own architecture (no slow emulation when building the arm64 image on amd64).
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# All dependencies, dev included (TypeScript lives in the root workspace).
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace apps/api --include-workspace-root --ignore-scripts
COPY tsconfig.base.json ./
COPY apps/api apps/api
RUN npm run build -w apps/api

# --- Production dependencies -------------------------------------------------------------
# Runs on the TARGET platform: bcrypt is a native module and must match the CPU.
# Debian (glibc) rather than Alpine (musl): native modules have prebuilt binaries for it,
# and the compiler is there as a fallback if one doesn't.
FROM ${NODE_IMAGE} AS prod-deps
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --workspace apps/api

# --- Final image -------------------------------------------------------------------------
# Only Node, production node_modules and the compiled code: no compiler, no TypeScript,
# no source, no dev dependencies.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app /app
COPY --from=build /app/apps/api/dist /app/apps/api/dist
WORKDIR /app/apps/api
# The `node` user (uid 1000) ships with the official image. Nothing here needs root, and
# the code can't write to its own files.
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
