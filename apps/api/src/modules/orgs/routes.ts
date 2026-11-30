import { Router } from 'express';
import type { AppDeps } from '../../app.js';
import { AppError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { createRequireRole, getMembership, ROLES } from '../../middleware/rbac.js';
import { invalidateStatusPages } from '../status/cache.js';
import { updateOrganizationSchema } from './schemas.js';
import * as orgService from './service.js';

export function orgsRouter({ db, redis }: AppDeps): Router {
  const router = Router();
  const requireRole = createRequireRole(db);

  router.use(requireAuth);

  router.get('/:orgId', requireRole(...ROLES.anyMember), async (req, res) => {
    const { orgId, role } = getMembership(req);
    const org = await orgService.getOrganization(db, orgId);
    res.json({ organization: org, role });
  });

  // Org settings. Owners and admins may change the status page slug (it's part of running
  // the monitors); renaming the organisation stays with the owner.
  router.patch('/:orgId', requireRole(...ROLES.editors), async (req, res) => {
    const patch = updateOrganizationSchema.parse(req.body);
    const { orgId, role } = getMembership(req);
    if (patch.name !== undefined && role !== 'owner') {
      throw new AppError(403, 'FORBIDDEN', 'Only the owner can rename the organisation');
    }
    const before = await orgService.getOrganization(db, orgId);
    const org = await orgService.updateOrganization(db, orgId, patch);
    // The cached public page shows the name, and the old slug must stop working (and a
    // cached "not found" for the new one must go) now rather than in up to 30 s.
    await invalidateStatusPages(redis, [before.slug, org.slug]);
    res.json({ organization: org });
  });

  return router;
}
