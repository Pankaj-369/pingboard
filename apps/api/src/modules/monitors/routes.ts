import { Router, type Request } from 'express';
import type { AppDeps } from '../../app.js';
import { AppError } from '../../lib/errors.js';
import type { UrlSafetyOptions } from '../../lib/url-safety.js';
import { requireAuth } from '../../middleware/auth.js';
import { createRequireRole, getMembership, ROLES } from '../../middleware/rbac.js';
import { createMonitorSchema, monitorParamsSchema, updateMonitorSchema } from './schemas.js';
import * as monitorService from './service.js';

/** The org id comes from the verified membership, never from the URL or body directly. */
const orgIdOf = (req: Request) => getMembership(req).orgId;

/** A malformed monitor id can't match any monitor, so it is a 404 like any unknown id. */
function monitorIdOf(req: Request): string {
  const parsed = monitorParamsSchema.safeParse(req.params);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'Monitor not found');
  return parsed.data.monitorId;
}

/** Mounted at /api/orgs/:orgId/monitors. Members read; admins and owners write. */
export function monitorsRouter(
  { db, redis, scheduler, events }: AppDeps,
  urlSafety: UrlSafetyOptions,
): Router {
  const writeDeps: monitorService.MonitorWriteDeps = { db, scheduler, urlSafety, events, redis };
  // mergeParams: makes :orgId from the mount path visible to requireRole.
  const router = Router({ mergeParams: true });
  const requireRole = createRequireRole(db);
  const canRead = requireRole(...ROLES.anyMember);
  const canWrite = requireRole(...ROLES.editors);

  router.use(requireAuth);

  router.get('/', canRead, async (req, res) => {
    res.json({ monitors: await monitorService.listMonitors(db, orgIdOf(req)) });
  });

  router.post('/', canWrite, async (req, res) => {
    const input = createMonitorSchema.parse(req.body);
    const monitor = await monitorService.createMonitor(writeDeps, orgIdOf(req), input);
    res.status(201).json({ monitor });
  });

  router.get('/:monitorId', canRead, async (req, res) => {
    res.json({ monitor: await monitorService.getMonitor(db, orgIdOf(req), monitorIdOf(req)) });
  });

  router.patch('/:monitorId', canWrite, async (req, res) => {
    const monitorId = monitorIdOf(req);
    const patch = updateMonitorSchema.parse(req.body);
    const monitor = await monitorService.updateMonitor(writeDeps, orgIdOf(req), monitorId, patch);
    res.json({ monitor });
  });

  router.delete('/:monitorId', canWrite, async (req, res) => {
    await monitorService.deleteMonitor(writeDeps, orgIdOf(req), monitorIdOf(req));
    res.status(204).end();
  });

  router.post('/:monitorId/pause', canWrite, async (req, res) => {
    const monitor = await monitorService.pauseMonitor(writeDeps, orgIdOf(req), monitorIdOf(req));
    res.json({ monitor });
  });

  router.post('/:monitorId/resume', canWrite, async (req, res) => {
    const monitor = await monitorService.resumeMonitor(writeDeps, orgIdOf(req), monitorIdOf(req));
    res.json({ monitor });
  });

  return router;
}
