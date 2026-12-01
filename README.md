# Pingboard

Uptime monitoring with incident alerts and public status pages. Add a URL, and background
workers check it on a schedule, record response times, open an incident when it stays down,
send alerts, and publish a public status page for your team.

> Work in progress. The build plan lives in [`docs/PLAN.md`](docs/PLAN.md).

## Tech stack

TypeScript everywhere. Node.js 22 + Express 5 API, PostgreSQL 16, Redis 7 + BullMQ,
React 19 + Vite frontend, Vitest for tests, Docker Compose for local services and GitHub
Actions for CI.

## Getting started

Requirements: Node.js 22.12+ (see `.nvmrc`) and Docker.

```bash
npm install                 # install all workspaces
cp .env.example .env        # local config (git-ignored)
docker compose up -d        # start Postgres and Redis (bound to 127.0.0.1)
npm run db:migrate          # create the tables
npm run dev                 # API on :3000, check worker, web on :5173
```

If another Postgres already uses port 5432, set `POSTGRES_PORT=5433` in `.env` and change
the port in `DATABASE_URL` and `DATABASE_URL_TEST` to match.

Check the API is up:

```bash
curl http://localhost:3000/healthz   # {"status":"ok"}: the process is alive
curl http://localhost:3000/readyz    # {"status":"ok","checks":{"database":"ok","redis":"ok"}}
```

## Scripts

| Command                 | What it does                                       |
| ----------------------- | -------------------------------------------------- |
| `npm run dev`           | API, check worker and web app in watch mode        |
| `npm test`              | All tests (needs `docker compose up -d`)           |
| `npm run test:coverage` | All tests with a coverage summary (and thresholds) |
| `npm run typecheck`     | `tsc --noEmit` in every workspace                  |
| `npm run lint`          | ESLint across the repo                             |
| `npm run format`        | Format with Prettier (`format:check` too)          |
| `npm run build`         | Production builds                                  |
| `npm run db:migrate`    | Apply pending migrations to `DATABASE_URL`         |
| `npm run db:generate`   | Create a migration after editing `db/schema.ts`    |
| `npm run db:studio`     | Browse the database in Drizzle Studio              |

Tests use a separate database (`DATABASE_URL_TEST`) and Redis db 1. They apply migrations
automatically and empty the tables before each test file, so dev data is never touched.

## API

Errors always look like `{ "error": { "code": "...", "message": "..." } }`.

### Auth

| Endpoint                  | What it does                                                         |
| ------------------------- | -------------------------------------------------------------------- |
| `POST /api/auth/register` | Create user + organisation (you become owner). Returns access token. |
| `POST /api/auth/login`    | Returns an access token and sets the refresh cookie.                 |
| `POST /api/auth/refresh`  | Swaps the refresh cookie for a new one plus a new access token.      |
| `POST /api/auth/logout`   | Revokes the refresh token and clears the cookie.                     |
| `GET /api/auth/me`        | Current user and their organisations with roles.                     |

Send the access token as `Authorization: Bearer <token>`. It lasts 15 minutes; the refresh
token is an httpOnly cookie that lasts 7 days and can be used once. Login and register are
limited to 10 attempts per IP per 15 minutes. `JWT_ACCESS_SECRET` (in `.env`) signs the
access tokens. Generate a long random one for any real deployment.

### Organisations

| Endpoint                 | What it does                                              |
| ------------------------ | --------------------------------------------------------- |
| `GET /api/orgs/:orgId`   | The organisation and your role in it (any member)         |
| `PATCH /api/orgs/:orgId` | Change `name` (owner only) and/or `slug` (owner or admin) |

The `slug` is the status page address, `/status/<slug>`: lowercase letters, digits and
single hyphens (not at the start or end), 3–40 characters, and not a reserved word such as
`api`, `admin`, `status`, `login` or `www`. A slug used by another organisation returns
`409 SLUG_TAKEN`; the unique index decides, so two orgs claiming the same slug at once get
one `200` and one `409`. Changing the slug breaks links already shared; renaming doesn't.

Non-members get `404` (the org's existence is not revealed); members without the required
role get `403`.

### Monitors

All under `/api/orgs/:orgId/monitors`. Any member can read; admins and owners can write.

| Endpoint                           | What it does                                       |
| ---------------------------------- | -------------------------------------------------- |
| `GET /`                            | List the org's monitors, with 24 h stats (below)   |
| `POST /`                           | Create a monitor                                   |
| `GET /:monitorId`                  | Get one monitor                                    |
| `PATCH /:monitorId`                | Change any subset of the fields below              |
| `DELETE /:monitorId`               | Delete a monitor (and its checks and incidents)    |
| `POST /:monitorId/pause`, `resume` | Pause or resume checks; resuming resets to pending |

Pausing a monitor that is down also closes its open incident.

Fields: `name`, `url` (http or https), `method` (`GET` or `HEAD`, default `GET`),
`intervalSeconds` (30–3600, default 60), `timeoutMs` (1000–30000 and less than the interval,
default 10000), `expectedStatus` (100–599, or `null` for any 2xx/3xx), `failureThreshold`
(1–20, default 3), `isPublic` (show on the status page, default `false`).

A monitor in another organisation returns `404`, exactly like one that doesn't exist.

The list adds `uptime24h` (percentage of successful checks in the last 24 hours) and
`avgResponseMs24h` (mean response time of the checks that got a response); both are `null`
when the monitor has no checks in that window. They are computed in one SQL query.

**SSRF guard:** a monitor's URL must resolve only to public IP addresses. Private, loopback
and link-local targets (e.g. `localhost`, `10.x`, `169.254.169.254`, and IPv6 forms that wrap
them such as `::ffff:7f00:1`, `2002:a9fe:a9fe::` or `64:ff9b::10.0.0.1`) are refused with
`400 UNSAFE_URL`. The same rule is enforced again on every connection the worker makes (see
[Security](#security)). To monitor local services during development, set
`ALLOW_PRIVATE_TARGETS=true` in `.env` (refused when `NODE_ENV=production`).

Each organisation can have at most 50 monitors and 10 alert channels; one more is refused
with `403 QUOTA_EXCEEDED`.

### Monitor stats and checks

Any member can read these; an unknown monitor (or another org's) returns `404`.

| Endpoint                                                 | What it does                          |
| -------------------------------------------------------- | ------------------------------------- |
| `GET /api/orgs/:orgId/monitors/:monitorId/stats?range=…` | Uptime figures and the response chart |
| `GET /api/orgs/:orgId/monitors/:monitorId/checks`        | The latest checks, newest first       |

`stats` takes `range=24h|7d|30d` (default `24h`) and returns:

- `uptime` and `avgResponseMs`, each for `24h`, `7d` and `30d` (`null` without checks), from
  one scan using aggregate `filter (where …)` clauses
- `series`: the range cut into buckets in SQL with `date_bin` (24 h → 15 minutes,
  7 d → 2 hours, 30 d → 6 hours). Each point has `bucket` (start time), `avgResponseMs`,
  `checks` and `failures`. Buckets are aligned to the clock, and empty ones are included
  (via `generate_series`) so a chart shows a gap instead of a line across missing data.

`checks` takes `limit` (1–100, default 50).

### Live events

A Server-Sent Events stream of the org's events, for any member: `check`,
`incident.opened`, `incident.resolved`, and `monitor.created` / `updated` / `paused` /
`resumed` / `deleted` (published by the API after each change).

| Endpoint                                 | What it does                                                |
| ---------------------------------------- | ----------------------------------------------------------- |
| `POST /api/orgs/:orgId/events/ticket`    | `201 { ticket }`: a single-use ticket, valid for 30 s       |
| `GET /api/orgs/:orgId/events?ticket=...` | The stream. Uses up the ticket; `401 INVALID_TICKET` if not |

The browser's `EventSource` can't send an `Authorization` header, so it first gets a ticket
with a normal Bearer request. The ticket is stored in Redis (only its SHA-256 hash), used up
atomically with `GETDEL`, and decides the user and org of the stream; a ticket for another
org is refused. A comment line every 25 s keeps idle connections open through proxies. Every
stream is ended after 10 minutes, so the client reconnects with a new ticket and membership
is checked again. Each API process holds one Redis subscriber and subscribes to an org's
channel only while one of its streams is open.

```bash
TICKET=$(curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  http://localhost:3000/api/orgs/$ORG_ID/events/ticket | node -pe 'JSON.parse(require("fs").readFileSync(0)).ticket')
curl -N "http://localhost:3000/api/orgs/$ORG_ID/events?ticket=$TICKET"
```

### Public status page

`GET /api/public/status/:slug` needs no login. It returns:

- `organization.name` and `overall`: `operational`, `partial_outage` or `major_outage`
  (paused monitors don't count, a monitor not yet checked isn't down)
- `monitors`: only those marked `isPublic`, each with `name`, `status`, `uptime` over 90
  days (weighted by checks) and `days`: 90 UTC days, oldest first, each `{ date, uptime }`
- `incidents`: open ones and those resolved in the last 90 days, public monitors only, with
  `monitorName`, `startedAt` and `resolvedAt`

Nothing else leaves the server: no ids, URLs, emails, alert channels or incident causes (a
check error can contain host names). An unknown slug and an organisation without public
monitors both return the same `404`, so slugs can't be probed.

Daily uptime comes from the `daily_monitor_stats` roll-up for complete days and from raw
checks for today (`modules/status/daily-uptime.ts`), so the 90 days survive raw checks being
deleted after 30. A day without checks (paused, not created yet, worker down) has
`uptime: null`: no data, not 100%.

Responses are cached in Redis by slug: a page for 30 s, a `404` for 10 s. `X-Cache: HIT` or
`MISS` shows which. Changing an organisation's name or slug, renaming or deleting a public
monitor, or making a monitor public or private clears the cache entry at once; check results
don't (they may show up to 30 s late). The endpoint is rate limited per IP (60 requests per
minute).

### Incidents

Read-only (the worker opens and resolves incidents). Any member can read.

| Endpoint                                             | What it does                          |
| ---------------------------------------------------- | ------------------------------------- |
| `GET /api/orgs/:orgId/incidents`                     | The org's incidents, newest first     |
| `GET /api/orgs/:orgId/monitors/:monitorId/incidents` | One monitor's incidents, newest first |

Query: `status=open|resolved` (default both), `limit` (1–100, default 50). Each incident has
`id`, `monitorId`, `monitorName`, `startedAt`, `resolvedAt` (`null` while open) and `cause`
(the error of the check that opened it).

### Alert channels

All under `/api/orgs/:orgId/alert-channels`. Any member can read; admins and owners can write.

| Endpoint                | What it does                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `GET /`                 | List the org's channels                                                                 |
| `POST /`                | Create a channel: `{ type: "webhook", name, url }` or `{ type: "email", name, to }`     |
| `GET /:channelId`       | Get one channel                                                                         |
| `PATCH /:channelId`     | Change `name`, `enabled`, and `url` (webhook) or `to` (email)                           |
| `DELETE /:channelId`    | Delete a channel                                                                        |
| `POST /:channelId/test` | Send a test notification now (5 per minute per user); `502 DELIVERY_FAILED` if it fails |

Creating a webhook channel returns its signing `secret` once. It is never shown again, and
webhook URLs are shown only as their origin (`https://hooks.slack.com/…`), because Slack and
Discord webhook URLs are credentials themselves. The URL and the secret are both stored
encrypted (see [Security](#security)). Webhook URLs get the same SSRF guard as monitor URLs.

**Webhooks** are `POST`ed as JSON:

```json
{
  "event": "incident.opened",
  "text": "🔴 Shop is DOWN: Connection refused (https://shop.example)",
  "content": "🔴 Shop is DOWN: Connection refused (https://shop.example)",
  "monitor": { "id": "…", "name": "Shop", "url": "https://shop.example" },
  "incident": { "id": "…", "startedAt": "…", "resolvedAt": null, "cause": "Connection refused" },
  "sentAt": "2026-01-01T12:00:00.000Z"
}
```

`text` makes it a valid Slack message and `content` a valid Discord message, so a Slack or
Discord webhook URL works as is. Every request is signed:

```
X-Pingboard-Timestamp: 1767268800
X-Pingboard-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>
```

To verify, recompute the HMAC over the raw body, compare in constant time and reject
timestamps older than 5 minutes (`verifyWebhookSignature` in
`apps/api/src/lib/webhook-signature.ts` does exactly this). Redirects are not followed.

`GET /api/orgs/:orgId/alert-deliveries?limit=…` lists the org's most recent deliveries
across all channels (any member, `limit` 1–100, default 50), with `event`, `status`,
`attempts`, `lastError` and the channel and monitor names. Channel settings are never
included.

**Email** goes through SMTP (`SMTP_*` in `.env`). Without `SMTP_HOST`, emails are written to
the worker log instead, which is handy in development.

## How checks run

The API and the worker are two processes built from the same code (`server.ts` and
`worker.ts`), so slow target sites never slow down API requests.

1. Creating, resuming or changing a monitor's interval upserts a **BullMQ job scheduler**
   keyed by the monitor id (`every` = the interval). Pausing or deleting removes it. The
   first check runs right away.
2. The worker (`npm run dev:worker -w apps/api`, or `start:worker` after a build) takes jobs
   from the `checks` queue, 10 at a time. For each one it loads the monitor from the
   database and makes the HTTP request (timeout via `AbortController`). Redirects are
   followed by our code, at most 5, each hop going through the SSRF guard again.
3. Failures are stored with a readable error such as `Timed out after 10000 ms`,
   `DNS lookup failed: host not found`, `Connection refused`, `TLS error: ...` or
   `Refused: the host points to a private or internal network address`.
4. In one transaction, with the monitor row locked (`SELECT … FOR UPDATE`), it stores the
   check, runs the incident state machine (`worker/incident-state.ts`) and saves the result:
   - `failureThreshold` failures in a row → status `down`, an incident opens. It starts
     at the first failed check of that streak, so the whole outage counts as downtime
   - the first success while `down` → status `up`, the incident is resolved
   - fewer failures in a row than the threshold change nothing (no alerts for a flapping site)
5. After the commit it publishes a `check` event (and `incident.opened` /
   `incident.resolved` when they happen) as JSON on the Redis channel `org:<orgId>`, for the
   live dashboard.
6. When an incident opens or resolves, the same transaction inserts one `alert_deliveries`
   row per enabled channel. Each row has an idempotency key
   (`<incidentId>_<event>_<channelId>`) with a unique index, so the same alert can never be
   recorded twice. After the commit each delivery is queued on the `alerts` queue with that
   key as its job id, so it can't be queued twice either.
7. The alerts worker sends the webhook or email and records the result (`sent`, attempts,
   last error). A failure is retried up to 5 attempts in total with exponential backoff
   (30 s, 1 min, 2 min, 4 min), then the delivery is marked `failed`. Delivery is
   at-least-once: if the worker dies right after a send, the alert may be sent again.
8. On startup the worker rebuilds every scheduler from the database, which is the source of
   truth, so Redis can be wiped or out of date without losing monitors. It also re-queues
   every delivery still `pending`.
9. Every check and every alert attempt logs one JSON line with stable fields (`monitorId`,
   `ok`, `statusCode`, `responseTimeMs`, `errorCode`; `deliveryId`, `channelType`,
   `attempt`, `status`). URLs and free-text errors are never logged, only codes.

### Daily maintenance (roll-up and retention)

A job scheduler on the `maintenance` queue runs once a day at 00:15 UTC (late enough for
checks started just before midnight to be stored). `worker/maintenance.ts`:

1. **Roll-up:** every complete UTC day that isn't rolled up yet becomes one
   `daily_monitor_stats` row per monitor: checks, successful checks, uptime %, average and
   p95 response time (`percentile_cont` in SQL). Today is never rolled up. The first run
   backfills all history; the upsert makes reruns harmless.
2. **Retention**, in batches of 5,000 rows so no lock is held for long: raw checks older than
   30 days, but **only for days already rolled up**; refresh tokens that expired or were
   revoked more than 30 days ago; alert deliveries older than 90 days.

It logs one line with the counts.

### Metrics

Prometheus text format (via `prom-client`), behind `Authorization: Bearer $METRICS_TOKEN`
(required in production; without it the endpoints answer `404`):

| Where                  | Metrics                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| API `GET /metrics`     | `pingboard_queue_jobs{queue,state}` (waiting, active, failed), `pingboard_alert_deliveries{status}`, `pingboard_open_incidents` |
| worker `:9464/metrics` | `pingboard_checks_total{result,error_code}`, `pingboard_check_duration_seconds` (histogram)                                     |

The worker is a separate process and its counters live in its memory, so it serves them on
its own port (`WORKER_METRICS_PORT`) and Prometheus scrapes both targets. The API's numbers
are read from the database and queues at scrape time. Both also export Node's process
metrics (`pingboard_api_*`, `pingboard_worker_*`).

Both processes shut down gracefully on `SIGTERM`/`SIGINT`. The API stops accepting requests,
and the worker waits for the checks and alerts in progress (up to 35 s). Then both close the
queues, Redis and the database pool.

## Security

- **SSRF at connection time.** Every outgoing request (monitor checks and webhooks) goes
  through one undici `Agent` (`createSafeDispatcher` in `apps/api/src/lib/url-safety.ts`).
  Its DNS lookup refuses private, loopback and link-local addresses, and the socket then
  connects to exactly the address that was checked. So a name that was public when the
  monitor was created but points at `10.0.0.5` later (DNS rebinding), or a redirect to
  `169.254.169.254`, fails the check without a request ever being sent.
- **Encrypted webhook URLs and secrets.** Both are stored as
  `enc:v<key version>:<iv>:<tag>:<ciphertext>` (AES-256-GCM, key `ALERT_SECRET_KEY`). The
  notifier decrypts them at send time; the API decrypts the URL only to show its origin.
  `npm run db:migrate` encrypts any plaintext value left from before and re-encrypts values
  from an older key version.
  **Rotating the key:** set the new key in `ALERT_SECRET_KEY`, raise
  `ALERT_SECRET_KEY_VERSION`, put the old one in `ALERT_SECRET_PREVIOUS_KEYS` as
  `"<old version>:<old key>"`, run `npm run db:migrate`, then remove the old key.
- **Rate limits** (Redis, per window of one minute): 300 requests per IP on all of `/api`,
  10 per 15 minutes on login/register, 60 per IP on the public status page, 5 test
  notifications per user, 30 live-events tickets per user and 30 stream connections per IP.
- **Client IP behind a proxy.** `TRUST_PROXY` is the number of proxies in front of the API.
  Leave it at `0` when clients connect directly: `X-Forwarded-For` is then ignored, because
  anyone can send that header to get a fresh rate-limit allowance. Behind Caddy set
  `TRUST_PROXY=1`, so the limits count the client address Caddy reports instead of Caddy's
  own address (which would put every user in one bucket).
- **Headers.** helmet on every response, with a CSP of `default-src 'none'` (the API only
  serves JSON). No CORS headers are sent: the web app reaches the API on its own origin
  through the proxy, so other sites can't read API responses. JSON bodies are capped at
  100 kb (`413 PAYLOAD_TOO_LARGE`).
- **Quotas:** 50 monitors and 10 alert channels per organisation.

## Web app

Open <http://localhost:5173> after `npm run dev`, create an account and you land on the
dashboard. In development Vite forwards `/api` to the API on `:3000`, so the browser sees one
origin: no CORS, and the refresh cookie works as is.

React 19, React Router 8 (declarative routes), TanStack Query for server data and Tailwind
CSS v4 (theme colours in `src/index.css`, no config file). Web tests (Vitest + Testing
Library, `npm test -w apps/web`) render the whole app against a fake API.

**Pages.**

- **Monitors**: the dashboard table (live), with add/edit, pause/resume and delete.
- **Monitor page** (`/monitors/:id`): uptime cards for 24 h / 7 d / 30 d, a Recharts
  response-time chart over the SQL-bucketed series (switch 24 h / 7 d / 30 d), the latest
  checks (live) and the incident history.
- **Alerts**: add webhook or email channels (a webhook's signing secret is shown once),
  enable/disable, send a test, delete; and the recent deliveries with their status.
- **Settings**: rename the organisation (owner only) and change the status page address
  (owner or admin), with a preview of the new link.
- **Status page** (`/status/:slug`, public, no login): an overall banner, each public service
  with its status, 90 daily uptime bars (tooltip per day; arrow keys move through the days)
  and the 90-day uptime, plus ongoing and past incidents. Days without data show as short
  grey bars. It refreshes every minute.

Members see everything read-only; admins and owners get the buttons that change things.

**How sign-in stays alive.** The access token (15 min) is kept only in memory, never in
`localStorage`. The refresh token is an `httpOnly` cookie the page can't read. The API
client (`src/lib/api-client.ts`):

1. sends every request with the access token
2. on `401` calls `POST /api/auth/refresh`; the cookie goes along automatically and the
   response has a new access token (the refresh token rotates at the same time)
3. retries the original request once; if the refresh failed, the user is sent to login

A page reload loses the in-memory token, so the app calls refresh once on start to restore
the session. Refreshes are single-flight: requests that hit `401` together share one
refresh, because sending the same one-time refresh token twice would look like theft and
log the user out everywhere.

**Live dashboard.** The layout opens one event stream for the signed-in org
(`src/lib/org-events.ts`). Events are written straight into the cached monitor list: a
`check` updates the status and "last checked", and monitor events add, change or remove rows,
so nothing polls and other tabs and members see changes at once. Every connection gets a new
ticket first. When the server ends an open stream (its 10-minute limit) the client reconnects
at once; when a stream fails to open it waits 5 s. After a reconnect it refetches the list
once, since events sent in between are lost. If the ticket request says the user is no longer
a member, it stops.

Refreshes of the access token take turns across browser tabs (Web Locks), so two tabs never
send the same one-time refresh cookie. Only a `401`/`403` from the refresh endpoint ends the
session; when the server is unreachable or returns `5xx`, the session is kept.

## Deployment

Production runs with Docker Compose on one VM (`docker-compose.prod.yml`): Caddy (automatic
HTTPS) in front of the web app and the API, plus the worker, Postgres and Redis on
internal networks. [docs/DEPLOY.md](docs/DEPLOY.md) walks through a first deployment to an
Oracle Cloud Always Free ARM VM with a free DuckDNS domain, backups included.

- `apps/api/Dockerfile`: one image for the API, the worker and the migration step;
  `apps/web/Dockerfile`: the static app served by Caddy. Both build for amd64 and arm64,
  and CI builds both on every pull request.
- `bash scripts/smoke-test.sh` starts the whole production stack locally with throwaway
  secrets and checks it end to end through the proxy (register, create a monitor, live
  events over SSE, headers, blocked `/metrics`), then removes everything.
- `scripts/backup-db.sh`: the nightly `pg_dump` with 7 copies kept.

## Repository layout

```
apps/api   Express API (app.ts builds the app, server.ts listens) and check worker (worker.ts)
apps/web   React frontend (Vite, React Router, TanStack Query, Tailwind)
docs/      Build plan and design notes
```
