import { and, eq } from 'drizzle-orm';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import type { Database } from '../db/client.js';
import { memberships } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { getUserId } from './auth.js';

export type MembershipRole = (typeof memberships.$inferSelect)['role'];

const orgIdSchema = z.uuid();

const orgNotFound = () => new AppError(404, 'NOT_FOUND', 'Organisation not found');

/**
 * Builds `requireRole(...roles)` for routes with an `:orgId` param. Mount after
 * requireAuth. Loads the caller's membership in that org and:
 *
 * - not a member (or not a valid id) -> 404, so outsiders can't even tell the org exists
 * - member, but role not allowed     -> 403
 * - allowed                          -> stores it on req.membership and continues
 *
 * Takes the database as an argument, like the routers, so tests can pass the test DB.
 */
export function createRequireRole(db: Database) {
  return (...allowed: MembershipRole[]): RequestHandler =>
    async (req, _res, next) => {
      const parsed = orgIdSchema.safeParse(req.params.orgId);
      if (!parsed.success) throw orgNotFound();
      const orgId = parsed.data;

      const [membership] = await db
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, getUserId(req))));

      if (!membership) throw orgNotFound();
      if (!allowed.includes(membership.role)) {
        throw new AppError(403, 'FORBIDDEN', 'Your role does not allow this action');
      }

      req.membership = { orgId, role: membership.role };
      next();
    };
}

/** Role groups from CLAUDE.md, so routes read like the rules. */
export const ROLES = {
  anyMember: ['owner', 'admin', 'member'],
  editors: ['owner', 'admin'],
  ownerOnly: ['owner'],
} as const satisfies Record<string, MembershipRole[]>;

/** The membership set by requireRole. For use in handlers mounted after it. */
export function getMembership(req: Request): { orgId: string; role: MembershipRole } {
  if (!req.membership) throw orgNotFound();
  return req.membership;
}
