// Worker entrypoint: runs the monitor checks. Same codebase as the API, separate process,
// so slow or failing target sites can never slow down API requests.
import { Worker } from 'bullmq';
import { WORKER_CONCURRENCY, WORKER_SHUTDOWN_TIMEOUT_MS } from './config/constants.js';
import { env } from './config/env.js';
import { createDatabase } from './db/client.js';
import { logger } from './lib/logger.js';
import { createOrgEventPublisher } from './lib/org-events.js';
import { createRedis } from './lib/redis.js';
import { registerShutdown } from './lib/shutdown.js';
import { processCheck, type CheckOutcome } from './worker/check-processor.js';
import { CHECKS_QUEUE, createChecksQueue, type CheckJobData } from './worker/queues.js';
import { createMonitorScheduler } from './worker/scheduler.js';

const log = logger.child({ process: 'worker' });

const { db, pool } = createDatabase(env.DATABASE_URL);
// A worker waits for jobs with blocking Redis commands; BullMQ requires
// maxRetriesPerRequest: null so ioredis never gives up on those commands.
const redis = createRedis(env.REDIS_URL, { maxRetriesPerRequest: null });
const checksQueue = createChecksQueue(redis);
const scheduler = createMonitorScheduler(checksQueue);
// Live events get their own connection with ioredis's normal retry limit: if Redis is
// down, publishing fails after a few retries (and is logged) instead of waiting forever
// and holding up checks that are already stored.
const publisherRedis = createRedis(env.REDIS_URL);
const events = createOrgEventPublisher(publisherRedis, log);

const worker = new Worker<CheckJobData, CheckOutcome>(
  CHECKS_QUEUE,
  (job) => processCheck({ db, events }, job.data),
  // Checks mostly wait on the network, so one process can run many at once.
  { connection: redis, concurrency: WORKER_CONCURRENCY },
);

worker.on('completed', (_job, outcome) => {
  if (outcome.status === 'skipped') {
    log.info({ monitorId: outcome.monitorId, reason: outcome.reason }, 'Check skipped');
  } else {
    const { ok, statusCode, responseTimeMs, error } = outcome.result;
    log.debug(
      { monitorId: outcome.monitorId, ok, statusCode, responseTimeMs, error },
      'Check done',
    );
    for (const { type, incident } of outcome.incidentChanges) {
      log.info({ monitorId: outcome.monitorId, incidentId: incident.id }, `Incident ${type}`);
    }
  }
});
// A failed job means a bug or an outage of our own (e.g. database down), not a site
// being down: those are stored as normal failed checks.
worker.on('failed', (job, error) => {
  log.error({ err: error, monitorId: job?.data.monitorId }, 'Check job failed');
});
// Without an 'error' listener the worker can stop processing after an error.
worker.on('error', (error) => {
  log.error({ err: error }, 'Worker error');
});

registerShutdown(
  [
    // Stops taking jobs and waits for the checks in progress to finish.
    { name: 'worker', run: () => worker.close() },
    { name: 'queue', run: () => checksQueue.close() },
    { name: 'redis', run: () => redis.quit() },
    { name: 'publisher redis', run: () => publisherRedis.quit() },
    { name: 'database', run: () => pool.end() },
  ],
  log,
  WORKER_SHUTDOWN_TIMEOUT_MS,
);

// Redis may have drifted from the database (e.g. Redis was down during an API write, or
// its data was lost), so rebuild every monitor's scheduler from the database on startup.
try {
  const summary = await scheduler.syncAll(db);
  log.info({ ...summary, concurrency: WORKER_CONCURRENCY }, 'Worker started, schedulers synced');
} catch (error) {
  log.fatal({ err: error }, 'Could not sync job schedulers on startup');
  process.exit(1);
}
