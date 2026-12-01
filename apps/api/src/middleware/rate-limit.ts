import type { Request } from 'express';
import { rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import type { Redis } from 'ioredis';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { AppError } from '../lib/errors.js';

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
}

/**
 * Limits requests per client IP (or per `keyBy(req)`, e.g. the user id) using counters in
 * Redis. Keeping the counters in Redis (not process memory) means the limit holds across
 * API restarts and across several API containers.
 *
 * The client IP is `req.ip`: the socket address, or with TRUST_PROXY set, the address
 * the trusted proxy put in X-Forwarded-For.
 */
export function createRateLimiter(
  redis: Redis,
  name: string,
  { limit, windowMs }: RateLimitOptions,
  keyBy?: (req: Request) => string,
): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    limit,
    ...(keyBy && { keyGenerator: keyBy }),
    // Send RateLimit-* headers so well-behaved clients can back off.
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new RedisStore({
      prefix: `rl:${name}:`,
      sendCommand: (command: string, ...args: string[]) =>
        redis.call(command, ...args) as Promise<RedisReply>,
    }),
    // Same JSON error shape as every other error.
    handler: (_req, _res, next) => {
      next(new AppError(429, 'RATE_LIMITED', 'Too many attempts, please try again later'));
    },
  });
}
