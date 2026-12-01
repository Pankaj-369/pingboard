// Worker entrypoint: runs the monitor checks and sends the alerts. Same codebase as the
// API, separate process, so slow or failing target sites can never slow down API requests.
import { Worker } from 'bullmq';
import {
  ALERT_WORKER_CONCURRENCY,
  WORKER_CONCURRENCY,
  WORKER_SHUTDOWN_TIMEOUT_MS,
} from './config/constants.js';
import { env } from './config/env.js';
import { createDatabase } from './db/client.js';
import { logger } from './lib/logger.js';
import { createOrgEventPublisher } from './lib/org-events.js';
import { createRedis } from './lib/redis.js';
import { keyringFromEnv } from './lib/secret-box.js';
import { createMetricsApp, createWorkerMetrics } from './lib/metrics.js';
import { createSafeDispatcher } from './lib/url-safety.js';
import { collectDefaultMetrics } from 'prom-client';
import type { Server } from 'node:http';
import { registerShutdown } from './lib/shutdown.js';
import { createAlertEnqueuer, requeuePendingDeliveries } from './modules/alerts/deliveries.js';
import { createMailer, createNotifier } from './modules/alerts/notifier.js';
import { processAlert, type AlertOutcome } from './worker/alert-processor.js';
import { processCheck, type CheckOutcome } from './worker/check-processor.js';
import { processMaintenance } from './worker/maintenance.js';
import {
  ALERTS_QUEUE,
  CHECKS_QUEUE,
  createAlertsQueue,
  createChecksQueue,
  createMaintenanceQueue,
  MAINTENANCE_QUEUE,
  type AlertJobData,
  type CheckJobData,
} from './worker/queues.js';
import { createMonitorScheduler, scheduleMaintenance } from './worker/scheduler.js';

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
const alertsQueue = createAlertsQueue(redis);
const alerts = createAlertEnqueuer(alertsQueue, log);
// Every outgoing request (checks and webhooks) goes through this pool, which refuses
// private addresses at connection time.
const dispatcher = createSafeDispatcher({ allowPrivate: env.ALLOW_PRIVATE_TARGETS });
const notifier = createNotifier({
  mailer: createMailer(env, log),
  from: env.SMTP_FROM,
  dispatcher,
  secrets: keyringFromEnv(env),
});

const worker = new Worker<CheckJobData, CheckOutcome>(
  CHECKS_QUEUE,
  (job) => processCheck({ db, events, alerts, dispatcher, log }, job.data),
  // Checks mostly wait on the network, so one process can run many at once.
  { connection: redis, concurrency: WORKER_CONCURRENCY },
);

const metrics = createWorkerMetrics();
collectDefaultMetrics({ register: metrics.registry, prefix: 'pingboard_worker_' });
// The worker's counters on their own small port (see lib/metrics.ts for why). Only with
// a token: without one there is nothing to protect them with.
let metricsServer: Server | undefined;
if (env.METRICS_TOKEN) {
  metricsServer = createMetricsApp(metrics.registry, env.METRICS_TOKEN).listen(
    env.WORKER_METRICS_PORT,
    () => log.info({ port: env.WORKER_METRICS_PORT }, 'Worker metrics listening'),
  );
}

// Each check outcome is logged by processCheck itself; here metrics and incident changes.
worker.on('completed', (_job, outcome) => {
  if (outcome.status !== 'checked') return;
  metrics.recordCheck({ ...outcome.result, durationMs: outcome.durationMs });
  for (const { type, incident } of outcome.incidentChanges) {
    log.info({ monitorId: outcome.monitorId, incidentId: incident.id }, `Incident ${type}`);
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

const alertWorker = new Worker<AlertJobData, AlertOutcome>(
  ALERTS_QUEUE,
  // attemptsMade counts the failed attempts so far, so this attempt is attemptsMade + 1.
  (job) =>
    processAlert({ db, notifier, log }, job.data, {
      number: job.attemptsMade + 1,
      max: job.opts.attempts ?? 1,
    }),
  { connection: redis, concurrency: ALERT_WORKER_CONCURRENCY },
);

// Every attempt (sent, retrying, failed, skipped) is logged by processAlert itself. A
// failed attempt is retried by BullMQ with backoff until the attempts run out.
alertWorker.on('error', (error) => {
  log.error({ err: error }, 'Alert worker error');
});

// The daily roll-up and retention job. Concurrency 1: two runs at once would only
// compete for the same rows.
const maintenanceQueue = createMaintenanceQueue(redis);
const maintenanceWorker = new Worker(MAINTENANCE_QUEUE, () => processMaintenance({ db, log }), {
  connection: redis,
  concurrency: 1,
});
maintenanceWorker.on('failed', (_job, error) => {
  log.error({ err: error }, 'Daily maintenance failed');
});
maintenanceWorker.on('error', (error) => {
  log.error({ err: error }, 'Maintenance worker error');
});

registerShutdown(
  [
    // Stop taking jobs and wait for the checks and alerts in progress, both at once so
    // the slowest check (30 s) and the slowest webhook (10 s) don't add up.
    {
      name: 'workers',
      run: () => Promise.all([worker.close(), alertWorker.close(), maintenanceWorker.close()]),
    },
    {
      name: 'queues',
      run: () => Promise.all([checksQueue.close(), alertsQueue.close(), maintenanceQueue.close()]),
    },
    { name: 'redis', run: () => redis.quit() },
    { name: 'publisher redis', run: () => publisherRedis.quit() },
    { name: 'database', run: () => pool.end() },
    { name: 'http pool', run: () => dispatcher.close() },
    {
      name: 'metrics server',
      run: () =>
        new Promise<void>((resolve) =>
          metricsServer ? metricsServer.close(() => resolve()) : resolve(),
        ),
    },
  ],
  log,
  WORKER_SHUTDOWN_TIMEOUT_MS,
);

// Redis may have drifted from the database (e.g. Redis was down during an API write, or
// its data was lost), so rebuild every monitor's scheduler from the database on startup,
// and queue any alert delivery that is still pending.
try {
  const summary = await scheduler.syncAll(db);
  const pendingAlerts = await requeuePendingDeliveries(db, alerts);
  await scheduleMaintenance(maintenanceQueue);
  log.info(
    { ...summary, pendingAlerts, concurrency: WORKER_CONCURRENCY },
    'Worker started, schedulers synced',
  );
} catch (error) {
  log.fatal({ err: error }, 'Could not sync job schedulers on startup');
  process.exit(1);
}
