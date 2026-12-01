import cookieParser from 'cookie-parser';
import express from 'express';
import type { Redis } from 'ioredis';
import { AUTH_RATE_LIMIT, PUBLIC_RATE_LIMIT, SSE_MAX_AGE_MS } from './config/constants.js';
import { env } from './config/env.js';
import type { Database } from './db/client.js';
import type { OrgEventPublisher, OrgEventSubscriber } from './lib/org-events.js';
import type { SecretKeyring } from './lib/secret-box.js';
import type { HostResolver } from './lib/url-safety.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import type { RateLimitOptions } from './middleware/rate-limit.js';
import { requestLogger } from './middleware/request-logger.js';
import { authRouter } from './modules/auth/routes.js';
import { checksRouter } from './modules/checks/routes.js';
import { eventsRouter } from './modules/events/routes.js';
import { alertChannelsRouter, alertDeliveriesRouter } from './modules/alerts/routes.js';
import type { Notifier } from './modules/alerts/notifier.js';
import { healthRouter } from './modules/health/routes.js';
import { incidentsRouter } from './modules/incidents/routes.js';
import { monitorsRouter } from './modules/monitors/routes.js';
import { orgsRouter } from './modules/orgs/routes.js';
import { statusRouter } from './modules/status/routes.js';
import type { MonitorScheduler } from './worker/scheduler.js';

/** Connections the app needs. Passed in, so tests can supply their own. */
export interface AppDeps {
  db: Database;
  redis: Redis;
  /** Keeps each monitor's BullMQ job scheduler in step with the database. */
  scheduler: MonitorScheduler;
  /** Sends test notifications to alert channels. */
  notifier: Notifier;
  /** Live org events from Redis, for the SSE stream. */
  orgEvents: OrgEventSubscriber;
  /** Announces monitor changes on the same channel. */
  events: OrgEventPublisher;
  /** Encrypts new webhook signing secrets before they are stored. */
  secrets: SecretKeyring;
}

/** Settings tests may override, e.g. a tiny rate limit to test the 429 path. */
export interface AppOptions {
  authRateLimit?: RateLimitOptions;
  /** Per-IP limit for the public status page. */
  publicRateLimit?: RateLimitOptions;
  /** DNS lookup for the SSRF guard. Tests pass a fake one so they never use real DNS. */
  resolveHost?: HostResolver;
  /** How long a live-events stream may stay open. Tests use a short one. */
  sseMaxAgeMs?: number;
}

/**
 * Builds the Express app without starting a server, so tests can pass it
 * straight to supertest and server.ts decides how to listen.
 */
export function buildApp(deps: AppDeps, options: AppOptions = {}): express.Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(requestLogger);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use(healthRouter(deps));
  app.use('/api/auth', authRouter(deps, options.authRateLimit ?? AUTH_RATE_LIMIT));
  app.use('/api/public/status', statusRouter(deps, options.publicRateLimit ?? PUBLIC_RATE_LIMIT));
  // Before the monitors router, which would otherwise see /monitors/:id/incidents (and
  // /stats, /checks) first.
  app.use('/api/orgs/:orgId', incidentsRouter(deps));
  app.use('/api/orgs/:orgId', checksRouter(deps));
  app.use('/api/orgs/:orgId/events', eventsRouter(deps, options.sseMaxAgeMs ?? SSE_MAX_AGE_MS));
  const urlSafety = {
    allowPrivate: env.ALLOW_PRIVATE_TARGETS,
    ...(options.resolveHost && { resolve: options.resolveHost }),
  };
  app.use('/api/orgs/:orgId/monitors', monitorsRouter(deps, urlSafety));
  app.use('/api/orgs/:orgId/alert-channels', alertChannelsRouter(deps, urlSafety));
  app.use('/api/orgs/:orgId/alert-deliveries', alertDeliveriesRouter(deps));
  app.use('/api/orgs', orgsRouter(deps));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
