import { Router, type Request } from 'express';
import type { AppDeps } from '../../app.js';
import { AppError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { createRequireRole, getMembership, ROLES } from '../../middleware/rbac.js';
import { monitorParamsSchema } from '../monitors/schemas.js';
import { listIncidentsQuerySchema } from './schemas.js';
import * as incidentService from './service.js';

const orgIdOf = (req: Request) => getMembership(req).orgId;

/** A malformed monitor id can't match any monitor, so it is a 404 like any unknown id. */
function monitorIdOf(req: Request): string {
  const parsed = monitorParamsSchema.safeParse(req.params);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'Monitor not found');
  return parsed.data.monitorId;
}

/**
 * Mounted at /api/orgs/:orgId. Read-only: incidents are opened and resolved by the
 * worker, never through the API. Any member of the org can read them.
 *
 * requireAuth is attached per route (not with router.use) because this router shares
 * its mount path with others; it should only act on the paths it actually serves.
 */
export function incidentsRouter({ db }: AppDeps): Router {
  const router = Router({ mergeParams: true });
  const canRead = [requireAuth, createRequireRole(db)(...ROLES.anyMember)];

  router.get('/incidents', ...canRead, async (req, res) => {
    const query = listIncidentsQuerySchema.parse(req.query);
    res.json({ incidents: await incidentService.listOrgIncidents(db, orgIdOf(req), query) });
  });

  router.get('/monitors/:monitorId/incidents', ...canRead, async (req, res) => {
    const monitorId = monitorIdOf(req);
    const query = listIncidentsQuerySchema.parse(req.query);
    const incidents = await incidentService.listMonitorIncidents(
      db,
      orgIdOf(req),
      monitorId,
      query,
    );
    res.json({ incidents });
  });

  return router;
}
