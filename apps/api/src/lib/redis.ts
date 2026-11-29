import { Redis, type RedisOptions } from 'ioredis';
import { logger } from './logger.js';

/**
 * Creates a Redis client. ioredis reconnects automatically; we only log errors,
 * because an unhandled 'error' event would otherwise be printed as a crash warning.
 */
export function createRedis(url: string, options: RedisOptions = {}): Redis {
  const redis = new Redis(url, options);
  redis.on('error', (error) => {
    logger.warn({ err: error }, 'Redis connection error');
  });
  return redis;
}
