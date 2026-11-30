import { Router, type Request } from 'express';
import type { AppDeps } from '../../app.js';
import { AppError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { createRequireRole, getMembership, ROLES } from '../../middleware/rbac.js';
import { monitorParamsSchema } from '../monitors/schemas.js';
import { listChecksQuerySchema, statsQuerySchema } from './schemas.js';
import * as checkService from './service.js';

const orgIdOf = (req: Request) => getMembership(req).orgId;

/** A malformed monitor id can't match any monitor, so it is a 404 like any unknown id. */
function monitorIdOf(req: Request): string {
  const parsed = monitorParamsSchema.safeParse(req.params);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'Monitor not found');
  return parsed.data.monitorId;
}

/**
 * Mounted at /api/orgs/:orgId. Read-only views of a monitor's checks, for any member.
 * requireAuth is per route because this router shares its mount path with others.
 */
export function checksRouter({ db }: AppDeps): Router {
  const router = Router({ mergeParams: true });
  const canRead = [requireAuth, createRequireRole(db)(...ROLES.anyMember)];

  router.get('/monitors/:monitorId/stats', ...canRead, async (req, res) => {
    const monitorId = monitorIdOf(req);
    const { range } = statsQuerySchema.parse(req.query);
    res.json(await checkService.getMonitorStats(db, orgIdOf(req), monitorId, range));
  });

  router.get('/monitors/:monitorId/checks', ...canRead, async (req, res) => {
    const monitorId = monitorIdOf(req);
    const { limit } = listChecksQuerySchema.parse(req.query);
    res.json({ checks: await checkService.listRecentChecks(db, orgIdOf(req), monitorId, limit) });
  });

  return router;
}
