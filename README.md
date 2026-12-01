# Pingboard

Uptime monitoring for small teams: Pingboard checks your sites on a schedule, opens an
incident when one stays down, alerts you by webhook or email, and publishes a public
status page.

[![CI](https://github.com/Pankaj-369/pingboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Pankaj-369/pingboard/actions/workflows/ci.yml)

**Live demo:** coming soon. It will have a read-only demo account, so you can look around
but not change anything.

## Screenshots

<!-- TODO: screenshot missing: docs/images/monitors.png (the monitors dashboard) -->
<!-- TODO: screenshot missing: docs/images/monitor-detail.png (uptime cards and response-time chart) -->
<!-- TODO: screenshot missing: docs/images/incident.png (an incident on the monitor page) -->
<!-- TODO: screenshot missing: docs/images/alert-delivery.png (alert deliveries on the Alerts page) -->
<!-- TODO: screenshot missing: docs/images/webhook-received.png (a signed webhook arriving at a receiver) -->

_Screenshots coming soon._

## What it does

- Checks HTTP(S) URLs every 30 seconds to 1 hour, recording status code and response time.
- Opens an incident only after several failures in a row (3 by default), so a single blip
  doesn't page anyone, and resolves it on the first success.
- Sends signed webhooks (Slack and Discord work as is) and emails, with retries.
- Updates the dashboard live as checks come in, without polling.
- Shows uptime and a response-time chart for 24 hours, 7 days and 30 days.
- Publishes a public status page per organisation with 90 days of daily uptime.
- Gives teams roles: owners and admins can change things, members can only look.

## How it works

```mermaid
flowchart LR
  browser["Browser<br/>(React app)"]
  caddy["Caddy<br/>HTTPS proxy"]
  api["API<br/>(Express)"]
  worker["Worker<br/>(BullMQ)"]
  pg[("PostgreSQL<br/>monitors, checks,<br/>incidents, roll-ups")]
  redis[("Redis<br/>queues, pub/sub,<br/>rate limits, cache")]
  sites["Monitored sites"]
  alerts["Webhooks / email"]

  browser -->|"HTTPS"| caddy
  caddy -->|"/api"| api
  api -->|"SSE live events"| browser
  api --> pg
  api -->|"job schedulers"| redis
  redis -->|"check + alert jobs"| worker
  worker -->|"HTTP checks<br/>(SSRF guarded)"| sites
  worker -->|"results, incidents<br/>(one transaction)"| pg
  worker -->|"publish org:&lt;id&gt; events"| redis
  redis -->|"subscribe"| api
  worker -->|"signed, retried"| alerts
```

The API and the worker are two processes built from the same TypeScript code. Each monitor
has a BullMQ job scheduler in Redis. The worker runs the checks, stores the results and any
incident change in Postgres in one transaction, then publishes an event on Redis. The API
streams that event to every open dashboard over Server-Sent Events.

## Engineering decisions

**Failure threshold and incident start time.** An incident opens only after
`failureThreshold` failures in a row (default 3, configurable 1–20), so a flapping site
(fail, ok, fail, ok) never opens one. Once it opens, its start time is the first failed
check of that streak, not the check that crossed the threshold, so the whole outage counts as
downtime. The rules are a pure function (`worker/incident-state.ts`) with unit tests. The
worker applies them in a transaction with the monitor row locked.

**SSRF guard at connect time.** Users choose the URLs our server requests, so a monitor
could point at `localhost` or the cloud metadata address `169.254.169.254`. Every outgoing
request (checks and webhooks) goes through one HTTP agent whose DNS lookup refuses private,
loopback and link-local addresses. The socket then connects to exactly the address that was
checked. So DNS rebinding (public when created, private later) and redirects to internal
addresses fail before any request is sent. URLs are also checked when they are saved, which
gives a clear error early.

**Idempotent, signed alerts.** When an incident opens or resolves, the same transaction
records one delivery per enabled channel. Each delivery has an idempotency key
(`incident_event_channel`) with a unique index, and the same key is the queue job id. The
same alert can't be stored or queued twice. Failed sends retry with exponential backoff, up
to 5 attempts. Webhooks carry an HMAC-SHA256 signature over a timestamp and the raw body,
so a receiver can verify them and reject replays.

**Queue worker.** Checks run in a separate worker process, so slow target sites never slow
down the API. Monitors are BullMQ job schedulers keyed by monitor id, so editing a monitor
replaces its schedule instead of adding a second one. On startup the worker rebuilds every
scheduler from Postgres, the source of truth, so losing Redis data doesn't lose monitors.

**SSE with tickets.** The browser's `EventSource` can't send an `Authorization` header, and
putting the access token in the URL would leak it into logs. The app first gets a
single-use ticket (valid 30 s, stored hashed in Redis, used up atomically with `GETDEL`),
then opens the stream with it. Streams end after 10 minutes and reconnect with a new ticket,
so a removed member stops getting events.

**Roll-ups and retention.** A daily job turns each complete UTC day of raw checks into one
`daily_monitor_stats` row per monitor (uptime, average and p95 response time, computed in
SQL). Raw checks are kept for 30 days, and only days that are already rolled up are deleted.
The 90-day status page reads the roll-ups, and a failed run never loses data. Deletes run in
batches of 5,000 so no lock is held for long.

**Production hardening.** The API refuses to start in production without an encryption key
for webhook secrets or a metrics token, or with private targets allowed. Webhook URLs and
secrets are encrypted at rest (AES-256-GCM). Rate limits are stored in Redis: 300 requests
per minute per IP on the API, 10 login/register attempts per 15 minutes, 60 per minute on
the public status page. Containers run as non-root users. Postgres, Redis and the metrics
endpoints sit on internal Docker networks; only Caddy is reachable from outside. Sign-up can
be closed with an invite code.

## Tech stack

| Layer    | Choice                                                                    |
| -------- | ------------------------------------------------------------------------- |
| Language | TypeScript (strict) everywhere                                            |
| Backend  | Node.js 22, Express 5, zod validation                                     |
| Data     | PostgreSQL 16 with Drizzle ORM and migrations                             |
| Jobs     | Redis 7 + BullMQ (job schedulers, retries with backoff)                   |
| Auth     | bcrypt, 15-minute JWT access tokens, rotating httpOnly refresh cookies    |
| Frontend | React 19, Vite, React Router, TanStack Query, Tailwind CSS v4, Recharts   |
| Tests    | Vitest, supertest, Testing Library; real Postgres and Redis in tests      |
| Ops      | Docker (amd64 + arm64), Docker Compose, Caddy, GitHub Actions, Prometheus |

## Quick start

Requirements: Node.js 22.12+ and Docker.

```bash
npm install
cp .env.example .env          # local settings (git-ignored)
docker compose up -d          # Postgres and Redis on 127.0.0.1
npm run db:migrate            # create the tables
npm run db:seed:demo          # demo organisation, 30 days of history; prints the login
npm run dev                   # API :3000, worker, web app :5173
```

Open <http://localhost:5173> and log in with the email and password the seed printed
(`demo@example.com` by default). That account is a read-only member. The public status
page is at <http://localhost:5173/status/acme-demo>. To create your own organisation, follow
**No account yet? Create one** on the login page.

If another Postgres already uses port 5432, set `POSTGRES_PORT=5433` in `.env` and change
the port in `DATABASE_URL` and `DATABASE_URL_TEST` to match.

## Tests and CI

```bash
npm test             # API and web tests (needs docker compose up -d)
npm run typecheck && npm run lint && npm run format:check
```

- **API integration tests** call the real Express app with supertest against a real Postgres
  and Redis: auth and refresh-token rotation (including reuse detection), roles and
  organisation isolation, quotas, rate limits, the status page and its cache, SSE tickets,
  and the demo seed.
- **Worker tests** run the check and alert processors against a local HTTP server that
  returns chosen status codes or delays, and cover retries, idempotency and the daily
  roll-up and retention.
- **Unit tests** cover the pure parts: the incident state machine, SSRF address rules,
  webhook signatures, encryption, uptime maths.
- **Web tests** render the whole React app against a fake API and drive it like a user.
- **CI** (GitHub Actions) runs typecheck, lint, format check, all tests with coverage
  thresholds and the production build on every pull request. It also builds both Docker
  images for amd64 and arm64.
- `bash scripts/smoke-test.sh` starts the full production stack locally and checks it end
  to end through the proxy. It runs locally, not in CI.

## Deployment

Production is one VM running Docker Compose: Caddy (automatic HTTPS), the web app, API,
worker, Postgres and Redis. [docs/DEPLOY.md](docs/DEPLOY.md) is a step-by-step guide for an
Oracle Cloud Always Free ARM VM, with backups and a checklist. The deployment is documented
but not live yet.

The full API reference, how checks and alerts run, and the security details are in
[docs/REFERENCE.md](docs/REFERENCE.md).

## Known limits and roadmap

- **Single region.** All checks run from one server, so an outage between that server and a
  site looks like the site being down. There's no confirmation from a second location.
- **HTTP(S) only.** No TCP, ping, DNS or keyword-in-page checks.
- **Alerts by webhook and email only.** No SMS or phone calls, and no escalation policies.
- **No team management yet.** Each sign-up creates its own organisation. There's no way to
  invite members to an existing one from the app.
- **Alerts are at-least-once.** If a worker dies right after sending, the alert may be
  sent again. Receivers can de-duplicate on the incident id and event in the payload.
- **Planned:** anomaly detection on response times, benchmarked on the Numenta Anomaly
  Benchmark (NAB). This is planned and not built yet.
