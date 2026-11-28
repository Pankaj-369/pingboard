// Adds the fields our middleware attaches to the request, so handlers get types.
import type { MembershipRole } from '../middleware/rbac.js';

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth. */
      auth?: { userId: string };
      /** Set by requireRole: the caller's membership in the org named by :orgId. */
      membership?: { orgId: string; role: MembershipRole };
    }
  }
}

export {};
