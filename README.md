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
docker compose up -d        # start Postgres and Redis
npm run dev                 # API on :3000, web on :5173
```

Check the API is up:

```bash
curl http://localhost:3000/healthz   # {"status":"ok"}
```

## Scripts

| Command             | What it does                              |
| ------------------- | ----------------------------------------- |
| `npm run dev`       | API and web app in watch mode             |
| `npm test`          | All tests (Vitest)                        |
| `npm run typecheck` | `tsc --noEmit` in every workspace         |
| `npm run lint`      | ESLint across the repo                    |
| `npm run format`    | Format with Prettier (`format:check` too) |
| `npm run build`     | Production builds                         |

## Repository layout

```
apps/api   Express API (app.ts builds the app, server.ts listens)
apps/web   React frontend
docs/      Build plan and design notes
```
