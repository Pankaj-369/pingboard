#!/usr/bin/env bash
# Smoke test for the production stack (docker-compose.prod.yml), run locally.
#
#   bash scripts/smoke-test.sh          (Linux, macOS, or Git Bash on Windows)
#
# Builds the images, starts the whole stack under its own project name with throwaway
# secrets, and checks it end to end THROUGH the Caddy proxy (https://localhost:8443):
#   register a user -> create a monitor -> the live-events (SSE) stream delivers events
# plus the proxy rules: SPA fallback, security headers, /metrics blocked, SSE not
# compressed, worker port not reachable. Everything is torn down at the end, volumes too.
#
# Needs: Docker with Compose v2, curl, node (only to parse JSON), and internet access
# (base images, and the worker checks https://example.com).
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=pingboard-smoke
ENV_FILE=.env.smoke # git-ignored (.env.*)
INVITE_CODE="smoke-invite-$(date +%s)"
HTTP_PORT=${SMOKE_HTTP_PORT:-8080}
HTTPS_PORT=${SMOKE_HTTPS_PORT:-8443}
BASE="https://localhost:${HTTPS_PORT}"
SSE_OUT=$(mktemp)
SSE_HEADERS=$(mktemp)

secret() { node -e "console.log(require('crypto').randomBytes($1).toString('$2'))"; }
compose() { docker compose -p "$PROJECT" -f docker-compose.prod.yml --env-file "$ENV_FILE" "$@"; }
# curl through the proxy. -k: Caddy's local CA (for "localhost") isn't trusted by this machine.
api() { curl -sk --fail-with-body "$@"; }
json() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s);console.log($1)})"; }
step() { printf '\n== %s\n' "$*"; }
pass() { printf '   ok: %s\n' "$*"; }
fail() { printf '   FAIL: %s\n' "$*" >&2; exit 1; }

cleanup() {
  [[ -n "${SSE_PID:-}" ]] && kill "$SSE_PID" 2>/dev/null || true
  step "Tearing down"
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -f "$ENV_FILE" "$SSE_OUT" "$SSE_HEADERS"
}
trap cleanup EXIT

cat > "$ENV_FILE" <<EOF
SITE_ADDRESS=localhost
HTTP_PORT=${HTTP_PORT}
HTTPS_PORT=${HTTPS_PORT}
POSTGRES_PASSWORD=$(secret 24 hex)
JWT_ACCESS_SECRET=$(secret 48 base64url)
ALERT_SECRET_KEY=$(secret 32 base64)
METRICS_TOKEN=$(secret 32 hex)
REGISTRATION_INVITE_CODE=${INVITE_CODE}
TRUST_PROXY=1
ALLOW_PRIVATE_TARGETS=false
EOF

step "Building images"
compose build --quiet

step "Starting the stack (migrate runs first, then api and worker)"
compose up -d --wait --wait-timeout 180
[[ "$(compose ps -a migrate --format '{{.State}} {{.ExitCode}}')" == "exited 0" ]] \
  || fail "migrate did not exit with code 0"
pass "migrate exited 0; all long-running services healthy"
compose ps --format '   {{.Service}}: {{.Status}}'

step "Proxy rules"
headers=$(curl -sk -D - -o /dev/null "$BASE/")
grep -qi '^content-security-policy: default-src .self.; script-src .self.' <<<"$headers" || fail "web CSP missing"
grep -qi '^strict-transport-security: max-age=31536000' <<<"$headers" || fail "HSTS missing"
grep -qi '^x-frame-options: DENY' <<<"$headers" || fail "X-Frame-Options missing"
grep -qi '^x-content-type-options: nosniff' <<<"$headers" || fail "nosniff missing"
pass "web app headers: CSP, HSTS, X-Frame-Options, nosniff"

status_page=$(curl -sk -w '%{http_code}' "$BASE/status/some-org")
[[ "$status_page" == *'<div id="root"></div>'*200 ]] || fail "SPA fallback for /status/:slug"
pass "SPA fallback: /status/some-org serves index.html (200)"

api_csp=$(curl -sk -D - -o /dev/null "$BASE/api/auth/me" | grep -i '^content-security-policy' || true)
grep -qi "default-src 'none'" <<<"$api_csp" || fail "API kept its own CSP"
pass "API responses keep the API's own CSP (default-src 'none')"

[[ "$(curl -sk -o /dev/null -w '%{http_code}' "$BASE/metrics")" == 404 ]] || fail "/metrics reachable"
pass "/metrics through the proxy: 404"
if docker exec "$(compose ps -q caddy)" wget -qO- -T 3 http://worker:9464/metrics >/dev/null 2>&1; then
  fail "worker metrics port reachable from the Caddy container"
fi
[[ -z "$(compose port worker 9464 2>/dev/null || true)" ]] || fail "port 9464 published to the host"
pass "worker port 9464: not published, not reachable from Caddy"
for svc in postgres redis; do
  [[ -z "$(docker port "$(compose ps -q "$svc")")" ]] || fail "$svc publishes a port"
done
pass "Postgres and Redis: no published ports"

step "Register a user through the proxy"
[[ $(api "$BASE/api/auth/registration" | json 'o.inviteRequired') == true ]] ||
  fail "invite code not required"
code=$(curl -sk -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/register"   -H 'content-type: application/json'   -d '{"email":"nope@example.com","password":"correct horse battery","name":"N","organizationName":"N"}')
[[ $code == 403 ]] || fail "register without invite code returned $code, expected 403"
pass "invite code required (403 without it)"
email="smoke-$(date +%s)@example.com"
register=$(api -X POST "$BASE/api/auth/register" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"password\":\"correct horse battery\",\"name\":\"Smoke\",\"organizationName\":\"Smoke Org\",\"inviteCode\":\"$INVITE_CODE\"}")
token=$(json 'o.accessToken' <<<"$register")
auth="Authorization: Bearer $token"
org=$(api "$BASE/api/auth/me" -H "$auth" | json 'o.organizations[0].id')
pass "registered $email, org $org"

step "Open the live-events stream (SSE) through the proxy"
ticket=$(api -X POST "$BASE/api/orgs/$org/events/ticket" -H "$auth" | json 'o.ticket')
curl -skN --max-time 60 -D "$SSE_HEADERS" "$BASE/api/orgs/$org/events?ticket=$ticket" >"$SSE_OUT" &
SSE_PID=$!
for _ in $(seq 1 50); do grep -q '^HTTP' "$SSE_HEADERS" 2>/dev/null && break; sleep 0.2; done
grep -qi '^content-type: text/event-stream' "$SSE_HEADERS" || fail "stream is not text/event-stream"
if grep -qi '^content-encoding' "$SSE_HEADERS"; then fail "stream is compressed"; fi
pass "stream open: text/event-stream, no Content-Encoding"

step "Create a monitor; its events must arrive on the open stream"
started=$(date +%s)
monitor=$(api -X POST "$BASE/api/orgs/$org/monitors" -H "$auth" -H 'content-type: application/json' \
  -d '{"name":"Example","url":"https://example.com","intervalSeconds":60}' | json 'o.monitor.id')
pass "monitor $monitor created"

wait_for() {
  for _ in $(seq 1 90); do grep -q "$1" "$SSE_OUT" && return 0; sleep 0.5; done
  return 1
}
wait_for '"type":"monitor.created"' || fail "no monitor.created event on the stream"
pass "monitor.created arrived after $(($(date +%s) - started)) s"
wait_for '"type":"check"' || fail "no check event on the stream (worker -> Redis -> API -> Caddy)"
check=$(grep -m1 '"type":"check"' "$SSE_OUT" | sed 's/^data: //')
pass "check event arrived after $(($(date +%s) - started)) s: $(json '`ok=${o.check.ok} status=${o.check.statusCode} ${o.check.responseTimeMs} ms`' <<<"$check")"

step "Smoke test passed"
