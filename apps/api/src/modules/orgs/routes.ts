import { Router } from 'express';
import type { AppDeps } from '../../app.js';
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

  // Org settings: owner only. The slug stays fixed so status page links don't break.
  router.patch('/:orgId', requireRole(...ROLES.ownerOnly), async (req, res) => {
    const { name } = updateOrganizationSchema.parse(req.body);
    const org = await orgService.renameOrganization(db, getMembership(req).orgId, name);
    res.json({ organization: org });
  });

  return router;
}
