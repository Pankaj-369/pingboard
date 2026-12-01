# Pingboard

Uptime monitoring with incident alerts and public status pages. Users add URLs; background
workers check them on a schedule, record response times, open incidents when a site stays
down, send alerts, and publish a public status page per team.

This is a portfolio project. Code quality, clear structure, tests and good commit/PR history
matter as much as features. The owner (Pankaj) wants to understand every line, so favour
readable code over clever code.

The build is split into PRs in `docs/PLAN.md`. Work on one PR at a time, only within its scope.

---

## Tech stack

| Layer | Choice |
|---|---|
| Language | TypeScript everywhere (`strict: true`) |
| Backend | Node.js 22, Express 5 |
| Validation | zod (request bodies, query params, env vars) |
| Database | PostgreSQL 16, Drizzle ORM + drizzle-kit migrations |
| Queue / jobs | Redis 7 + BullMQ (Job Schedulers for repeating checks) |
| Auth | bcrypt password hashing, JWT access token (15 min) + rotating refresh token (httpOnly cookie, 7 days) |
| Real-time | Server-Sent Events (SSE), fed by Redis pub/sub |
| Email | nodemailer (SMTP); logs to console when SMTP is not configured |
| Logging | pino + pino-http (JSON logs, request ids) |
| Frontend | React 19 + Vite + TypeScript, React Router, TanStack Query, Tailwind CSS, Recharts |
| Tests | Vitest (+ supertest for API); integration tests use real Postgres and Redis |
| Infra | Docker, Docker Compose, GitHub Actions CI; production on an Oracle Cloud VM behind Caddy (HTTPS) |

Before using a library API you are unsure about (especially BullMQ Job Schedulers, Drizzle,
Express 5, Tailwind v4), check its current documentation instead of guessing.

---

## Repository layout

```
pingboard/
├── apps/
│   ├── api/                 # Express API + background worker (same codebase, two entrypoints)
│   │   ├── src/
│   │   │   ├── config/      # env parsing (zod), constants
│   │   │   ├── db/          # drizzle schema, client, migrations
│   │   │   ├── modules/     # feature folders: auth, orgs, monitors, checks, incidents, alerts, status
│   │   │   │   └── <feature>/  routes.ts, service.ts, schemas.ts, *.test.ts
│   │   │   ├── worker/      # BullMQ queues, processors, scheduler
│   │   │   ├── lib/         # shared helpers (errors, http client, crypto, logger, redis)
│   │   │   ├── middleware/  # auth, rbac, error handler, rate limit, request logging
│   │   │   ├── app.ts       # builds the Express app (no listen) – used by tests
│   │   │   ├── server.ts    # API entrypoint
│   │   │   └── worker.ts    # worker entrypoint
│   │   └── test/            # test setup, factories, helpers
│   └── web/                 # React frontend
├── research/                # anomaly-detection benchmark (NAB) scripts and results
├── docs/                    # PLAN.md, architecture notes, deployment guide
├── docker-compose.yml       # local dev: postgres + redis
├── docker-compose.prod.yml  # production: api, worker, web, postgres, redis, caddy
└── .github/workflows/       # CI
```

Each feature module keeps HTTP handling in `routes.ts`, business logic in `service.ts`
and zod schemas in `schemas.ts`. Route handlers stay thin.

---

## Domain model (summary)

- **users**: email (unique), password_hash, name
- **organizations**: name, slug (unique, used in the public status page URL)
- **memberships**: user_id + org_id (composite PK), role `owner | admin | member`
- **refresh_tokens**: user_id, token_hash (never store raw tokens), expires_at, revoked_at, replaced_by
- **monitors**: org_id, name, url, method `GET | HEAD`, interval_seconds (30–3600), timeout_ms,
  expected_status (nullable = any 2xx/3xx), failure_threshold (default 3), is_paused, is_public,
  status `pending | up | down | paused`, consecutive_failures, last_checked_at
- **checks**: monitor_id, checked_at, ok, status_code, response_time_ms, error. Index on (monitor_id, checked_at desc)
- **incidents**: monitor_id, started_at, resolved_at, cause. Partial unique index: one open incident per monitor
- **alert_channels**: org_id, type `webhook | email`, name, config (jsonb), enabled
- **alert_deliveries**: channel_id, incident_id, event `opened | resolved`, status `pending | sent | failed`,
  attempts, last_error, idempotency_key (unique)

Roles: `member` can view everything in the org; `admin` and `owner` can create, edit and delete
monitors and alert channels; only `owner` can manage members and org settings.

---

## Core flows

1. **Scheduling**: creating, updating, pausing or deleting a monitor upserts or removes a BullMQ
   job scheduler keyed by monitor id. The worker re-syncs all schedulers on startup.
2. **Check**: the worker loads the monitor, makes the HTTP request with a timeout
   (AbortController), and records the result.
3. **Incident state machine** (pure function, unit-tested):
   - N consecutive failures (N = failure_threshold) while up → status `down`, open incident, emit `opened`
   - first success while down → status `up`, resolve incident, emit `resolved`
   - check result + state update + incident change happen in one DB transaction with the monitor row locked
4. **Alerts**: for every emitted event × enabled channel, insert an alert_delivery
   (`ON CONFLICT (idempotency_key) DO NOTHING`) and enqueue an alert job with the same id.
   Webhooks are signed with HMAC-SHA256 (`X-Pingboard-Signature`, `X-Pingboard-Timestamp`).
   Retries use exponential backoff (5 attempts).
5. **Real-time**: the worker publishes check and incident events on Redis channel `org:<orgId>`;
   the API streams them to the dashboard over SSE.
6. **Status page**: public, no auth, cached in Redis for 30 seconds.

---

## Coding conventions

- TypeScript strict; no `any` unless justified in a comment.
- Validate every external input with zod: request bodies, params, query strings, env vars.
- Throw `AppError(status, code, message)` for expected errors; one central error middleware turns
  errors into `{ error: { code, message } }`. Never leak stack traces in responses.
- Never log secrets, tokens, passwords or full webhook URLs.
- Use parameterised queries only (Drizzle handles this; never string-build SQL).
- Time: store timestamps as `timestamptz` in UTC.
- Names: files `kebab-case.ts`, React components `PascalCase.tsx`, DB columns `snake_case`.
- Keep functions small; extract pure logic (state machine, uptime maths, anomaly detection) so it
  can be unit-tested without a database.
- Add a short comment only where the *why* is not obvious.

## Security rules

- Passwords: bcrypt, cost 12. Refresh tokens: random 256-bit, store SHA-256 hash, rotate on every
  refresh; if a revoked token is reused, revoke all of that user's tokens.
- SSRF guard: before each check, resolve the hostname and refuse private, loopback and link-local
  IPs unless `ALLOW_PRIVATE_TARGETS=true` (dev only).
- Rate limit auth routes strictly and other routes loosely (Redis-backed store).
- helmet (CSP `default-src 'none'`). No CORS: the browser reaches the API on the web app's own origin
  through the proxy (Vite in development, Caddy in production), so the API sends no CORS headers.
  Cookies `httpOnly`, `secure` in production, `sameSite=lax`.
- Secrets only in `.env` (git-ignored). Keep `.env.example` up to date with every variable.

---

## Commands

Keep these working (add them in the PR that introduces the tooling):

```
npm install                 # install all workspaces
docker compose up -d        # start local postgres + redis
npm run db:migrate          # apply migrations
npm run dev                 # api + worker + web in watch mode
npm test                    # all tests
npm run typecheck           # tsc --noEmit in every workspace
npm run lint                # eslint
npm run build               # production builds
```

---

## Testing rules

- Every PR adds or updates tests for what it changes. Do not open a PR with failing tests.
- Unit tests for pure logic; integration tests (supertest) for API routes against a real test
  database (`DATABASE_URL_TEST`), reset between test files.
- Worker logic is tested by calling processor functions directly, using a local HTTP test server
  that returns chosen status codes or delays.
- Run `npm run typecheck && npm run lint && npm test` before every commit that ends a PR.
- Run `npm run format:check` before **every** commit. CI runs it as a required check;
  fix failures with `npx prettier --write <file>`.

---

## Git and PR workflow

- One branch per PR from `docs/PLAN.md`: `feat/<short-name>`, `fix/<short-name>`, `chore/<short-name>`.
- Small, logical commits with Conventional Commit messages (`feat(auth): add refresh token rotation`).
  Several commits per PR is good; one giant commit is not.
- Open the PR with `gh pr create`. The PR description must contain:
  1. **What** changed (bullet list)
  2. **Why**, including key design decisions and alternatives considered
  3. **How to test** locally
  4. **Learning notes**: 3–6 bullets explaining the most important concepts in this PR in plain
     language, so the owner can explain them in an interview
- Do not merge PRs yourself. Stop after opening the PR and summarise it.
- Never commit `.env`, secrets, `node_modules`, build output or large data files.

## Definition of done (every PR)

- Scope matches the PR in `docs/PLAN.md`; nothing from later PRs sneaks in.
- format:check, typecheck, lint and tests pass locally and in CI.
- `.env.example`, README and docs updated if behaviour or setup changed.
- PR opened with the description format above.
