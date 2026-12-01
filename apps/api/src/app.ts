import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
import type { Registry } from 'prom-client';
import {
  API_RATE_LIMIT,
  AUTH_RATE_LIMIT,
  CHANNEL_TEST_RATE_LIMIT,
  EVENTS_RATE_LIMIT,
  PUBLIC_RATE_LIMIT,
  SSE_MAX_AGE_MS,
} from './config/constants.js';
import { env } from './config/env.js';
import type { Database } from './db/client.js';
import type { OrgEventPublisher, OrgEventSubscriber } from './lib/org-events.js';
import { metricsHandler } from './lib/metrics.js';
import type { SecretKeyring } from './lib/secret-box.js';
import type { HostResolver } from './lib/url-safety.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createRateLimiter, type RateLimitOptions } from './middleware/rate-limit.js';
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
  /** Served at GET /metrics (createApiMetrics). */
  metrics: Registry;
}

/** Settings tests may override, e.g. a tiny rate limit to test the 429 path. */
export interface AppOptions {
  authRateLimit?: RateLimitOptions;
  /** Per-IP limit for the public status page. */
  publicRateLimit?: RateLimitOptions;
  /** Per-IP limit on everything under /api. */
  apiRateLimit?: RateLimitOptions;
  /** Per-user limit on "send a test notification". */
  channelTestRateLimit?: RateLimitOptions;
  /** Per-user limit on live-events tickets, per-IP on opening the stream. */
  eventsRateLimit?: RateLimitOptions;
  /** Proxy hops to trust for the client IP (TRUST_PROXY). */
  trustProxy?: number;
  /** Bearer token for GET /metrics (METRICS_TOKEN); undefined = endpoint off (404). */
  metricsToken?: string;
  /** Code POST /api/auth/register requires (REGISTRATION_INVITE_CODE); undefined = open. */
  registrationInviteCode?: string;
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
  // Behind Caddy (TRUST_PROXY=1), req.ip is the client from X-Forwarded-For; with 0 the
  // header is ignored, so a client can't pick its own IP to dodge per-IP rate limits.
  app.set('trust proxy', options.trustProxy ?? env.TRUST_PROXY);
  app.use(requestLogger);
  // The API only serves JSON, so its CSP allows nothing at all: no scripts, styles,
  // frames or forms. The web app is served separately (by Caddy) with its own policy.
  // No CORS middleware: the browser reaches the API on the web app's own origin through
  // the proxy, so cross-origin requests get no Access-Control-Allow-Origin and are refused.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use(healthRouter(deps));
  // Outside /api: for Prometheus, not the browser. Protected by its own token instead.
  app.get(
    '/metrics',
    metricsHandler(
      deps.metrics,
      'metricsToken' in options ? options.metricsToken : env.METRICS_TOKEN,
    ),
  );
  app.use('/api', createRateLimiter(deps.redis, 'api', options.apiRateLimit ?? API_RATE_LIMIT));
  app.use(
    '/api/auth',
    authRouter(
      deps,
      options.authRateLimit ?? AUTH_RATE_LIMIT,
      'registrationInviteCode' in options
        ? options.registrationInviteCode
        : env.REGISTRATION_INVITE_CODE,
    ),
  );
  app.use('/api/public/status', statusRouter(deps, options.publicRateLimit ?? PUBLIC_RATE_LIMIT));
  // Before the monitors router, which would otherwise see /monitors/:id/incidents (and
  // /stats, /checks) first.
  app.use('/api/orgs/:orgId', incidentsRouter(deps));
  app.use('/api/orgs/:orgId', checksRouter(deps));
  app.use(
    '/api/orgs/:orgId/events',
    eventsRouter(
      deps,
      options.sseMaxAgeMs ?? SSE_MAX_AGE_MS,
      options.eventsRateLimit ?? EVENTS_RATE_LIMIT,
    ),
  );
  const urlSafety = {
    allowPrivate: env.ALLOW_PRIVATE_TARGETS,
    ...(options.resolveHost && { resolve: options.resolveHost }),
  };
  app.use('/api/orgs/:orgId/monitors', monitorsRouter(deps, urlSafety));
  app.use(
    '/api/orgs/:orgId/alert-channels',
    alertChannelsRouter(deps, urlSafety, options.channelTestRateLimit ?? CHANNEL_TEST_RATE_LIMIT),
  );
  app.use('/api/orgs/:orgId/alert-deliveries', alertDeliveriesRouter(deps));
  app.use('/api/orgs', orgsRouter(deps));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
