import { buildApp } from './app.js';
import { API_SHUTDOWN_TIMEOUT_MS } from './config/constants.js';
import { env } from './config/env.js';
import { createDatabase } from './db/client.js';
import { logger } from './lib/logger.js';
import { createMailer, createNotifier } from './modules/alerts/notifier.js';
import { createOrgEventPublisher, createOrgEventSubscriber } from './lib/org-events.js';
import { createRedis } from './lib/redis.js';
import { keyringFromEnv } from './lib/secret-box.js';
import { createSafeDispatcher } from './lib/url-safety.js';
import { registerShutdown } from './lib/shutdown.js';
import { createChecksQueue } from './worker/queues.js';
import { createMonitorScheduler } from './worker/scheduler.js';

const { db, pool } = createDatabase(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);
// The API only adds and removes job schedulers; the worker process runs the checks.
const checksQueue = createChecksQueue(redis);
const scheduler = createMonitorScheduler(checksQueue);

// For "send a test notification"; incident alerts are sent by the worker.
const secrets = keyringFromEnv(env);
const notifier = createNotifier({
  mailer: createMailer(env, logger),
  from: env.SMTP_FROM,
  dispatcher: createSafeDispatcher({ allowPrivate: env.ALLOW_PRIVATE_TARGETS }),
  secrets,
});

// Subscribe mode blocks other commands on a connection, so live events get their own.
const orgEvents = createOrgEventSubscriber(createRedis(env.REDIS_URL));

const events = createOrgEventPublisher(redis, logger);

const server = buildApp({ db, redis, scheduler, notifier, orgEvents, events, secrets }).listen(
  env.PORT,
  () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API listening');
  },
);

// Docker sends SIGTERM on stop: stop accepting requests, let in-flight ones finish,
// then close connections. The queue goes before Redis because it uses that connection.
registerShutdown(
  [
    {
      name: 'http server',
      run: () =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          // Open SSE streams never finish by themselves and would hold close() up.
          orgEvents.endAll();
        }),
    },
    { name: 'event subscriber', run: () => orgEvents.close() },
    { name: 'queue', run: () => checksQueue.close() },
    { name: 'redis', run: () => redis.quit() },
    { name: 'database', run: () => pool.end() },
  ],
  logger,
  API_SHUTDOWN_TIMEOUT_MS,
);
