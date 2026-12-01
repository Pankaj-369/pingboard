# syntax=docker/dockerfile:1
#
# The web app: a static Vite build served by Caddy on port 8080 (internal only; the
# front Caddy in docker-compose.prod.yml handles HTTPS and routing). Build from the root:
#   docker build -f apps/web/Dockerfile -t pingboard-web .

# --- Build the static files --------------------------------------------------------------
# HTML, JS and CSS are the same on every CPU, so this runs on the build machine's own
# architecture; only the small final stage is per-platform.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace apps/web --include-workspace-root
COPY tsconfig.base.json ./
COPY apps/web apps/web
RUN npm run build -w apps/web

# --- Serve them --------------------------------------------------------------------------
FROM caddy:2 AS runtime
COPY docker/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
# Non-root. Caddy only reads /srv here, but it still wants writable data/config dirs.
ENV XDG_DATA_HOME=/tmp/caddy-data XDG_CONFIG_HOME=/tmp/caddy-config
USER 65534:65534
EXPOSE 8080
