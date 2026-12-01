import { env } from './env.js';

/** Access tokens are short-lived: a stolen one is only useful for 15 minutes. */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

/** Refresh tokens last a week, and each one can be used exactly once (rotation). */
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const REFRESH_COOKIE_NAME = 'pb_refresh';

/**
 * bcrypt work factor: each +1 doubles the time to hash (and to brute-force).
 * 12 takes ~200 ms. Tests use the minimum so the suite stays fast; the hashes are
 * still real bcrypt hashes, just cheaper ones.
 */
export const BCRYPT_COST = env.NODE_ENV === 'test' ? 4 : 12;

/** Login/register attempts allowed per IP per window. */
export const AUTH_RATE_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };

/** Checks one worker process runs at the same time. They mostly wait on the network. */
export const WORKER_CONCURRENCY = 10;

/** API shutdown limit: in-flight requests are short. */
export const API_SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * Worker shutdown limit: longer than the slowest possible check (30 s timeout) so
 * in-progress checks can finish and be stored. A check cut off anyway is picked up
 * again by BullMQ as a "stalled" job.
 */
export const WORKER_SHUTDOWN_TIMEOUT_MS = 35_000;

/**
 * Alert retries: 5 attempts in total. BullMQ waits 2^(n-1) × delay after failure n:
 * 30 s, 1 min, 2 min, 4 min, so a receiver gets about 7.5 minutes to come back.
 */
export const ALERT_RETRY = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 30_000 },
};

/** Alert deliveries one worker process sends at the same time. */
export const ALERT_WORKER_CONCURRENCY = 5;

/**
 * How often an open SSE stream gets a comment line. Proxies (and some browsers) close a
 * connection that has been silent for a while; this keeps quiet streams alive.
 */
export const SSE_HEARTBEAT_MS = 25_000;

/** How long a live-events ticket can wait to be used. It only bridges two requests. */
export const SSE_TICKET_TTL_SECONDS = 30;

/**
 * Every live-events stream is ended after this long; the browser reconnects with a new
 * ticket, which re-checks membership. So a removed member stops receiving events within
 * this time, even though an open stream is never re-authorised by itself.
 */
export const SSE_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Public status page cache: a found page for 30 s (visitors may see data up to 30 s old,
 * but a popular page costs one database read per 30 s), a "not found" for 10 s (a slug
 * created a moment ago appears quickly, random slugs still can't hammer the database).
 */
export const STATUS_PAGE_CACHE_SECONDS = { found: 30, notFound: 10 } as const;

/** Public status page requests allowed per IP per window. Generous for people, not for scripts. */
export const PUBLIC_RATE_LIMIT = { limit: 60, windowMs: 60 * 1000 };

/**
 * Most monitors and alert channels one organisation may have. Every monitor costs a
 * request on its interval, so an unbounded count would let one account turn the worker
 * into a traffic generator.
 */
export const ORG_QUOTAS = { monitors: 50, alertChannels: 10 } as const;

/** Every /api request, per client IP. Generous: a busy dashboard stays far below it. */
export const API_RATE_LIMIT = { limit: 300, windowMs: 60 * 1000 };

/**
 * "Send a test notification", per user. Each call makes our server send a real email or
 * webhook right away, so it must not become a way to spam someone.
 */
export const CHANNEL_TEST_RATE_LIMIT = { limit: 5, windowMs: 60 * 1000 };

/**
 * Live-events tickets (per user) and stream connections (per IP). A dashboard needs one of
 * each every 10 minutes, or a few more after network hiccups.
 */
export const EVENTS_RATE_LIMIT = { limit: 30, windowMs: 60 * 1000 };
