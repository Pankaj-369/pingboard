import { buildApp } from './app.js';
import { env } from './config/env.js';
import { createDatabase } from './db/client.js';
import { logger } from './lib/logger.js';
import { createRedis } from './lib/redis.js';
import { createChecksQueue } from './worker/queues.js';
import { createMonitorScheduler } from './worker/scheduler.js';

const { db, pool } = createDatabase(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);
// The API only adds and removes job schedulers; the worker process runs the checks.
const checksQueue = createChecksQueue(redis);
const scheduler = createMonitorScheduler(checksQueue);

const server = buildApp({ db, redis, scheduler }).listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API listening');
});

// Docker sends SIGTERM on stop: finish in-flight requests, close connections, then exit.
function shutdown(signal: string): void {
  logger.info({ signal }, 'Shutting down');
  server.close((error) => {
    if (error) logger.error({ err: error }, 'Error closing HTTP server');
    Promise.allSettled([pool.end(), redis.quit()])
      .then(() => process.exit(error ? 1 : 0))
      .catch(() => process.exit(1));
  });
  // Don't wait forever on idle keep-alive connections.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
