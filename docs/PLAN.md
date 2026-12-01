# Pingboard – build plan

Fifteen small PRs. Each one is reviewable on its own and leaves the app working.
Claude Code reads `CLAUDE.md` automatically; this file says *what* each PR contains.

**How to run a PR:** start Claude Code in the repo (`claude`), paste the prompt from that PR,
let it work, review the diff, ask it to explain anything unclear, then merge on GitHub
and `git checkout main && git pull` before the next PR.

Rough pace: 2 PRs a day → v1 in about 7–8 working days.

---

## Step 0 – one-time setup (you, about 20 minutes)

1. Install: Node 22, Docker Desktop, Git, GitHub CLI (`gh`), and run `gh auth login`.
2. Create an empty **public** repo on GitHub called `pingboard` (no README) and clone it.
3. Copy `CLAUDE.md` into the repo root and this file to `docs/PLAN.md`.
4. Commit and push to `main`: `git add . && git commit -m "docs: add project spec and build plan" && git push`.
5. On GitHub: Settings → Branches → protect `main` (require PRs, require CI to pass once CI exists).

---

## PR 1 – Monorepo scaffold and tooling
**Branch:** `chore/scaffold`

- npm workspaces: `apps/api`, `apps/web` (web can be a placeholder Vite app for now)
- Shared `tsconfig.base.json` (strict), ESLint (typescript-eslint) + Prettier, `.editorconfig`
- `apps/api`: Express 5 app split into `app.ts` (builds app) and `server.ts` (listens);
  `GET /healthz` returns `{ status: "ok" }`
- `config/env.ts`: zod-validated env vars, fails fast with a clear message
- pino logger + pino-http with request ids; central error handler + `AppError`
- Vitest + supertest set up; one test for `/healthz`
- `docker-compose.yml` with Postgres 16 and Redis 7 (named volumes, health checks)
- `.env.example`, `.gitignore`, root scripts from CLAUDE.md (`dev`, `test`, `typecheck`, `lint`, `build`)
- GitHub Actions CI: on push/PR, with Postgres and Redis service containers, run install,
  typecheck, lint, test

**Done when:** `docker compose up -d && npm run dev` serves `/healthz`; CI is green.

> **Prompt:** Implement PR 1 from docs/PLAN.md following CLAUDE.md. Create branch chore/scaffold, make small conventional commits, run typecheck, lint and tests, then open the PR with gh using the required description format.

---

## PR 2 – Database schema and migrations
**Branch:** `feat/db-schema`

- Drizzle schema for every table in CLAUDE.md, with enums, foreign keys (cascade deletes where
  sensible), indexes, and the partial unique index for open incidents
- drizzle-kit config, first migration committed, `npm run db:migrate` and `npm run db:studio`
- `db/client.ts` with a pooled `pg` connection; `/readyz` endpoint that checks DB and Redis
- Test helpers: create/reset test database, small factories (user, org, monitor)

**Done when:** migrations apply to a fresh DB; `/readyz` reports both dependencies.

> **Prompt:** Implement PR 2 from docs/PLAN.md following CLAUDE.md. Branch feat/db-schema. Explain each table and index choice in the PR learning notes.

---

## PR 3 – Authentication and organisations
**Branch:** `feat/auth`

- `POST /api/auth/register` (creates user + organisation + owner membership; slug generated from org name)
- `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `GET /api/auth/me`
- Access JWT in the response body; refresh token in an httpOnly cookie; rotation and reuse detection
- `requireAuth` middleware; `requireRole(...roles)` middleware that loads the membership for `:orgId`
- Strict rate limit on auth routes (Redis store)
- Tests: register/login happy paths, wrong password, duplicate email, refresh rotation,
  reuse of an old refresh token revokes the session family, role checks

> **Prompt:** Implement PR 3 from docs/PLAN.md following CLAUDE.md. Branch feat/auth. In the learning notes, explain access vs refresh tokens, rotation, and reuse detection.

---

## PR 4 – Monitors API
**Branch:** `feat/monitors-api`

- CRUD under `/api/orgs/:orgId/monitors` (list, create, get, update, delete) plus pause/resume
- zod rules: valid http(s) URL, interval 30–3600 s, timeout 1000–30000 ms and less than the interval
- Members can read; admins/owners can write
- SSRF guard helper (`lib/url-safety.ts`) used at creation time (and later at check time)
- Tests: validation errors, RBAC (member cannot create), cross-org access is denied (404), SSRF guard unit tests

> **Prompt:** Implement PR 4 from docs/PLAN.md following CLAUDE.md. Branch feat/monitors-api. Include tests proving one organisation can never read another organisation's monitors.

---

## PR 5 – Worker: scheduling and checks
**Branch:** `feat/worker-checks`

- `worker.ts` entrypoint; BullMQ `checks` queue; a scheduler service that upserts/removes a job
  scheduler per monitor (called from the monitors service) and re-syncs all on startup
- HTTP check executor: timeout via AbortController, follows redirects, measures response time,
  maps errors to readable messages (timeout, DNS failure, connection refused, TLS error)
- Processor stores a `checks` row and updates `last_checked_at`
- Graceful shutdown for API and worker (close server, workers, Redis, DB pool on SIGTERM)
- Tests: executor against a local test HTTP server (200, 500, slow response → timeout)

> **Prompt:** Implement PR 5 from docs/PLAN.md following CLAUDE.md. Branch feat/worker-checks. Check the current BullMQ docs for Job Schedulers before writing the scheduler.

---

## PR 6 – Incidents
**Branch:** `feat/incidents`

- Pure function `evaluateCheck(state, result) → { nextState, events }` with full unit tests
  (threshold reached, recovery, flapping, paused monitor)
- Processor runs check insert + monitor update + incident open/resolve in one transaction with
  `SELECT … FOR UPDATE` on the monitor row
- Publish check/incident events to Redis channel `org:<orgId>`
- API: list incidents per monitor and per org
- Tests: integration test drives a monitor through up → down → up and asserts exactly one incident

> **Prompt:** Implement PR 6 from docs/PLAN.md following CLAUDE.md. Branch feat/incidents. In the learning notes, explain why the row lock and transaction prevent duplicate incidents.

---

## PR 7 – Alerting pipeline
**Branch:** `feat/alerts`

- Alert channels CRUD under `/api/orgs/:orgId/alert-channels` (webhook: url + generated secret; email: address)
- `POST …/alert-channels/:id/test` sends a test notification
- On incident events: create `alert_deliveries` idempotently and enqueue jobs on an `alerts` queue
  (job id = idempotency key); 5 attempts with exponential backoff; record status and last error
- Webhook payload works for Slack and Discord too (include `text` and `content` fields);
  HMAC-SHA256 signature + timestamp headers
- Email via nodemailer; console fallback in dev
- Tests: signature verification, duplicate events produce one delivery, retry marks failed after max attempts

> **Prompt:** Implement PR 7 from docs/PLAN.md following CLAUDE.md. Branch feat/alerts. Explain idempotency keys and HMAC signing in the learning notes.

---

## PR 8 – Frontend foundation and auth
**Branch:** `feat/web-auth`

- Vite + React + TypeScript + Tailwind + React Router + TanStack Query
- API client: keeps the access token in memory, retries once after calling `/refresh` on 401
- Pages: register, login; protected layout with sidebar (Monitors, Alerts, Settings) and logout
- Simple, clean UI: neutral palette, one accent colour, consistent spacing; loading and error states
- Vite dev proxy for `/api`

> **Prompt:** Implement PR 8 from docs/PLAN.md following CLAUDE.md. Branch feat/web-auth. Keep components small and explain the token refresh flow in the learning notes.

---

## PR 9 – Dashboard and live updates
**Branch:** `feat/web-dashboard`

- API: `GET /api/orgs/:orgId/events` SSE endpoint (accepts the access token as a query param,
  since EventSource cannot send headers), subscribed to Redis `org:<orgId>`, with heartbeats
- API: monitor list includes 24 h uptime % and average response time
- Dashboard: table of monitors (status dot, name, URL, uptime 24 h, avg response, last checked),
  add/edit monitor form (modal), pause/resume, delete with confirmation
- Live updates: SSE events update the TanStack Query cache, no full refetch loop

> **Prompt:** Implement PR 9 from docs/PLAN.md following CLAUDE.md. Branch feat/web-dashboard. Explain SSE vs WebSockets and why we chose SSE in the learning notes.

---

## PR 10 – Monitor detail, alerts UI, settings
**Branch:** `feat/web-detail`

- API: stats endpoint (uptime 24 h / 7 d / 30 d; response time series bucketed with `date_bin`)
- Monitor page: stat cards, response-time chart (Recharts), recent checks, incidents list
- Alerts page: manage channels, send test, show recent deliveries and their status
- Settings page: org name, status page slug + link

> **Prompt:** Implement PR 10 from docs/PLAN.md following CLAUDE.md. Branch feat/web-detail. Do the time bucketing in SQL, not in JavaScript.

---

## PR 11 – Public status page
**Branch:** `feat/status-page`

- `GET /api/public/status/:slug`: org name, public monitors with current status, 90-day daily
  uptime bars, open incidents; cached in Redis for 30 s
- Web route `/status/:slug`: no login, mobile friendly, overall banner
  ("All systems operational" / "Partial outage")

> **Prompt:** Implement PR 11 from docs/PLAN.md following CLAUDE.md. Branch feat/status-page. Explain the caching strategy and its trade-off in the learning notes.

---

## PR 12 – Hardening
**Branch:** `chore/hardening`

- Data retention: daily job deletes raw checks older than 30 days after rolling them into a
  `daily_monitor_stats` table (uptime %, avg/p95 response time); status page and 30 d stats read from it
- General API rate limit, helmet, CORS check, request body size limits
- SSRF guard also enforced at check time (DNS can change after creation)
- Structured logs for every check/alert outcome; basic metrics endpoint (checks run, failures, queue depth)
- Raise test coverage on services to a sensible level and report it in CI

> **Prompt:** Implement PR 12 from docs/PLAN.md following CLAUDE.md. Branch chore/hardening.

---

## PR 13 – Response-time anomaly detection (research feature)
**Branch:** `feat/anomaly-detection`

Based on Hochenbaum, Vallis & Kejariwal (2017), *Automatic Anomaly Detection in the Cloud Via
Statistical Learning* (arXiv:1704.07706), evaluated on the Numenta Anomaly Benchmark (NAB,
github.com/numenta/NAB, Lavin & Ahmad 2015).

- `lib/anomaly/`: two pure, unit-tested detectors over a sliding window of response times
  1. **Baseline:** static threshold (e.g. > 3× median)
  2. **Robust detector:** median/MAD-based generalised ESD test in the spirit of S-H-ESD
     (seasonal decomposition optional; document what was simplified and why)
- Worker: after each successful check, run the robust detector on the last N response times;
  emit a `degraded` event (shown on dashboard, optional alert) with cooldown to avoid alert spam
- `research/`: script that runs both detectors over NAB data files and writes results in NAB's
  format; instructions to score them with NAB's official scorer; `research/RESULTS.md` with the
  score table and a short honest discussion
- README section: "Research: anomaly detection" with the comparison

> **Prompt:** Implement PR 13 from docs/PLAN.md following CLAUDE.md. Branch feat/anomaly-detection. Read the paper's method section first, keep the detectors pure and well commented, and be explicit in RESULTS.md about every simplification.

---

## PR 14 – Production deployment
**Branch:** `chore/deploy`

- Multi-stage Dockerfiles: one image for api and worker (different start commands), one for web
  (static build served by Caddy)
- `docker-compose.prod.yml`: caddy (automatic HTTPS), web, api, worker, postgres, redis;
  restart policies, health checks, volumes, no exposed DB/Redis ports
- `docs/DEPLOY.md`: Oracle Cloud Always Free VM step by step (instance, firewall/security list,
  Docker install, DNS or free subdomain, `.env`, first deploy, backups with `pg_dump` cron)
- Optional: GitHub Actions deploy job over SSH on merge to `main`
- Deployment checklist (from PR 12), in DEPLOY.md:
  - `ALERT_SECRET_KEY`: 32 random bytes, base64 (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`); required in production
  - `TRUST_PROXY=1` (the API sits behind Caddy), so per-IP rate limits see the real client IP
  - `METRICS_TOKEN`: a long random string; required in production. Prometheus scrapes the API's `/metrics` and the worker's port `9464`, both with `Authorization: Bearer <token>`; neither is exposed through Caddy
  - Run `npm run db:migrate` **before** starting the new API and worker: it applies the schema and encrypts webhook URLs and secrets; webhooks stored in plaintext fail until it has run

> **Prompt:** Implement PR 14 from docs/PLAN.md following CLAUDE.md. Branch chore/deploy. Write DEPLOY.md for someone deploying to a VM for the first time.

---

## PR 15 – README and portfolio polish
**Branch:** `docs/readme`

- README: one-line pitch, live demo link, screenshots/GIF, features, architecture diagram (Mermaid),
  tech stack, design decisions (BullMQ vs cron, SSE vs WebSockets, idempotent alerts, row locking),
  research section, local setup, testing, deployment, roadmap (v2: AI root-cause analysis)
- Seed script with demo data for screenshots

> **Prompt:** Implement PR 15 from docs/PLAN.md following CLAUDE.md. Branch docs/readme. Write the README for a recruiter who has 60 seconds and an engineer who has 10 minutes.

---

## v2 (later) – AI layer
Inspired by RCACopilot (Chen et al., 2023, arXiv:2305.15778): when an incident opens, collect
diagnostics (status code, DNS/TLS/timing details, headers, error snippet), have an LLM predict a
root-cause category and write a short explanation; evaluate accuracy on a labelled set of
deliberately injected failures. Plus incident summaries and weekly reliability reports.
