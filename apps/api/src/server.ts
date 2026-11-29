import { buildApp } from './app.js';
import { API_SHUTDOWN_TIMEOUT_MS } from './config/constants.js';
import { env } from './config/env.js';
import { createDatabase } from './db/client.js';
import { logger } from './lib/logger.js';
import { createMailer, createNotifier } from './modules/alerts/notifier.js';
import { createRedis } from './lib/redis.js';
import { registerShutdown } from './lib/shutdown.js';
import { createChecksQueue } from './worker/queues.js';
import { createMonitorScheduler } from './worker/scheduler.js';

const { db, pool } = createDatabase(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);
// The API only adds and removes job schedulers; the worker process runs the checks.
const checksQueue = createChecksQueue(redis);
const scheduler = createMonitorScheduler(checksQueue);

// For "send a test notification"; incident alerts are sent by the worker.
const notifier = createNotifier({ mailer: createMailer(env, logger), from: env.SMTP_FROM });

const server = buildApp({ db, redis, scheduler, notifier }).listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API listening');
});

// Docker sends SIGTERM on stop: stop accepting requests, let in-flight ones finish,
// then close connections. The queue goes before Redis because it uses that connection.
registerShutdown(
  [
    {
      name: 'http server',
      run: () =>
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    },
    { name: 'queue', run: () => checksQueue.close() },
    { name: 'redis', run: () => redis.quit() },
    { name: 'database', run: () => pool.end() },
  ],
  logger,
  API_SHUTDOWN_TIMEOUT_MS,
);
