import { sql } from 'drizzle-orm';
import { Router } from 'express';
import type { AppDeps } from '../../app.js';
import { checkReadiness } from './service.js';

/**
 * /healthz: "is the process alive?" No dependencies, so a restart loop is never
 *   triggered by a database outage.
 * /readyz: "can it serve traffic?" Checks Postgres and Redis; 503 if either is down,
 *   so a load balancer can stop sending requests until they recover.
 */
export function healthRouter({ db, redis }: AppDeps): Router {
  const router = Router();

  router.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/readyz', async (req, res) => {
    const report = await checkReadiness({
      database: () => db.execute(sql`select 1`),
      redis: () => redis.ping(),
    });

    if (!report.ready) req.log.warn({ checks: report.checks }, 'Not ready');
    res
      .status(report.ready ? 200 : 503)
      .json({ status: report.ready ? 'ok' : 'unavailable', checks: report.checks });
  });

  return router;
}
