import { Router } from 'express';
import type { AppDeps } from '../../app.js';
import { AppError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { createRequireRole, getMembership, ROLES } from '../../middleware/rbac.js';
import { updateOrganizationSchema } from './schemas.js';
import * as orgService from './service.js';

export function orgsRouter({ db }: AppDeps): Router {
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
    const org = await orgService.updateOrganization(db, orgId, patch);
    res.json({ organization: org });
  });

  return router;
}
