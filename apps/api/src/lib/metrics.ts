// Prometheus metrics. Two processes, two sources, both served in the Prometheus text
// format by prom-client and protected by the same bearer token (METRICS_TOKEN):
//
//   API    GET /metrics          state read at scrape time: queue depth (both queues),
//                                alert deliveries by status, open incidents
//   worker GET :9464/metrics     counters only the worker sees: checks run by result,
//                                check duration histogram
//
// Why not one endpoint? Counters live in the memory of the process that counts them.
// Copying the worker's counters into the API (via Redis or the database) would cost a
// write per check and still break with several workers; Prometheus is built to scrape
// each process and add the series up itself.
import { createHash, timingSafeEqual } from 'node:crypto';
import { count, isNull } from 'drizzle-orm';
import express, { type RequestHandler } from 'express';
import { Counter, Gauge, Histogram, Registry } from 'prom-client';
import type { Database } from '../db/client.js';
import { alertDeliveries, incidents } from '../db/schema.js';
import { AppError } from './errors.js';

/** `a === b` in constant time, so response timing reveals nothing about the token. */
export function tokensMatch(a: string, b: string): boolean {
  // Hashing first gives both sides the same length, which timingSafeEqual requires.
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Serves a registry, only to callers with `Authorization: Bearer <token>`. Without a
 * token configured (development), the endpoint doesn't exist: 404.
 */
export function metricsHandler(registry: Registry, token: string | undefined): RequestHandler {
  return async (req, res) => {
    if (!token) throw new AppError(404, 'NOT_FOUND', 'Route GET /metrics not found');
    const header = req.headers.authorization ?? '';
    const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    if (!given || !tokensMatch(given, token)) {
      throw new AppError(401, 'UNAUTHORIZED', 'A valid metrics token is required');
    }
    res.set('Content-Type', registry.contentType).send(await registry.metrics());
  };
}

/** The part of a BullMQ queue the metrics need. */
export interface CountableQueue {
  name: string;
  getJobCounts(...states: ('waiting' | 'active' | 'failed')[]): Promise<Record<string, number>>;
}

/** The API's registry: gauges computed when Prometheus scrapes. */
export function createApiMetrics({
  db,
  queues,
}: {
  db: Database;
  queues: CountableQueue[];
}): Registry {
  const registry = new Registry();

  new Gauge({
    name: 'pingboard_queue_jobs',
    help: 'Jobs in each BullMQ queue, by state',
    labelNames: ['queue', 'state'] as const,
    registers: [registry],
    async collect() {
      this.reset();
      for (const queue of queues) {
        const counts = await queue.getJobCounts('waiting', 'active', 'failed');
        for (const state of ['waiting', 'active', 'failed'] as const) {
          this.set({ queue: queue.name, state }, counts[state] ?? 0);
        }
      }
    },
  });

  new Gauge({
    name: 'pingboard_alert_deliveries',
    help: 'Alert deliveries in the database (last 90 days, see retention), by status',
    labelNames: ['status'] as const,
    registers: [registry],
    async collect() {
      this.reset();
      // Every status appears, at 0 when there are none, so graphs have no gaps.
      for (const status of ['pending', 'sent', 'failed'] as const) this.set({ status }, 0);
      const rows = await db
        .select({ status: alertDeliveries.status, n: count() })
        .from(alertDeliveries)
        .groupBy(alertDeliveries.status);
      for (const { status, n } of rows) this.set({ status }, n);
    },
  });

  new Gauge({
    name: 'pingboard_open_incidents',
    help: 'Incidents that are not resolved yet',
    registers: [registry],
    async collect() {
      const [row] = await db
        .select({ n: count() })
        .from(incidents)
        .where(isNull(incidents.resolvedAt));
      this.set(row!.n);
    },
  });

  return registry;
}

/** The worker's counters, updated after every check. */
export function createWorkerMetrics() {
  const registry = new Registry();
  const checksTotal = new Counter({
    name: 'pingboard_checks_total',
    help: 'Checks run, by result (ok or failed) and error code ("" when ok)',
    labelNames: ['result', 'error_code'] as const,
    registers: [registry],
  });
  const checkDuration = new Histogram({
    name: 'pingboard_check_duration_seconds',
    help: 'Wall time of a check, redirects included, by result',
    labelNames: ['result'] as const,
    // Up to the longest allowed timeout (30 s).
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [registry],
  });

  return {
    registry,
    recordCheck(check: { ok: boolean; errorCode: string | null; durationMs: number }) {
      const result = check.ok ? 'ok' : 'failed';
      checksTotal.inc({ result, error_code: check.errorCode ?? '' });
      checkDuration.observe({ result }, check.durationMs / 1000);
    },
  };
}

/** The worker's tiny HTTP app: only GET /metrics. */
export function createMetricsApp(registry: Registry, token: string | undefined): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.get('/metrics', metricsHandler(registry, token));
  // Errors (401, 404) as plain status codes: nobody but Prometheus calls this.
  app.use(((error, _req, res, _next) => {
    res.status(error instanceof AppError ? error.status : 500).end();
  }) as express.ErrorRequestHandler);
  return app;
}
