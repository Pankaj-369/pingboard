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
npm run dev                 # API on :3000, web on :5173
```

If another Postgres already uses port 5432, set `POSTGRES_PORT=5433` in `.env` and change
the port in `DATABASE_URL` and `DATABASE_URL_TEST` to match.

Check the API is up:

```bash
curl http://localhost:3000/healthz   # {"status":"ok"}: the process is alive
curl http://localhost:3000/readyz    # {"status":"ok","checks":{"database":"ok","redis":"ok"}}
```

## Scripts

| Command               | What it does                                    |
| --------------------- | ----------------------------------------------- |
| `npm run dev`         | API and web app in watch mode                   |
| `npm test`            | All tests (needs `docker compose up -d`)        |
| `npm run typecheck`   | `tsc --noEmit` in every workspace               |
| `npm run lint`        | ESLint across the repo                          |
| `npm run format`      | Format with Prettier (`format:check` too)       |
| `npm run build`       | Production builds                               |
| `npm run db:migrate`  | Apply pending migrations to `DATABASE_URL`      |
| `npm run db:generate` | Create a migration after editing `db/schema.ts` |
| `npm run db:studio`   | Browse the database in Drizzle Studio           |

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

| Endpoint                 | Who                 |
| ------------------------ | ------------------- |
| `GET /api/orgs/:orgId`   | Any member          |
| `PATCH /api/orgs/:orgId` | Owner (rename only) |

Non-members get `404` (the org's existence is not revealed); members without the required
role get `403`.

## Repository layout

```
apps/api   Express API (app.ts builds the app, server.ts listens)
apps/web   React frontend
docs/      Build plan and design notes
```
