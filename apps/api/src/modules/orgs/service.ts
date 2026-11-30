import { eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { organizations } from '../../db/schema.js';
import { isUniqueViolation } from '../../lib/db-errors.js';
import { AppError } from '../../lib/errors.js';
import type { UpdateOrganizationInput } from './schemas.js';
import { isValidSlug, slugify, withRandomSuffix } from './slug.js';

type Organization = typeof organizations.$inferSelect;
type Executor = Pick<Database, 'insert' | 'transaction'>;

const SLUG_ATTEMPTS = 5;

/**
 * Inserts an organisation with a slug derived from its name, adding a random suffix
 * if the slug is taken. Each attempt runs in a nested transaction (a SAVEPOINT):
 * in Postgres a failed statement aborts the whole transaction, but rolling back to
 * the savepoint undoes only that one insert, so the caller's transaction survives.
 */
export async function createOrganization(db: Executor, name: string): Promise<Organization> {
  const base = slugify(name);
  // "API" or "Ab" would give a reserved or too-short slug: suffix it from the start.
  const plainIsUsable = isValidSlug(base);

  for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt++) {
    const slug = attempt === 0 && plainIsUsable ? base : withRandomSuffix(base);
    try {
      return await db.transaction(async (savepoint) => {
        const [org] = await savepoint.insert(organizations).values({ name, slug }).returning();
        return org!;
      });
    } catch (error) {
      if (!isUniqueViolation(error, 'organizations_slug_unique')) throw error;
    }
  }

  throw new AppError(409, 'SLUG_UNAVAILABLE', 'Could not find a free URL for this organisation');
}

export async function getOrganization(db: Database, orgId: string): Promise<Organization> {
  const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
  if (!org) throw new AppError(404, 'NOT_FOUND', 'Organisation not found');
  return org;
}

/**
 * Changes the org's name and/or status page slug. Uniqueness of the slug is left to the
 * unique index: checking with a SELECT first would let two orgs claim the same slug at the
 * same moment, while the index makes the second UPDATE fail, which becomes a 409.
 */
export async function updateOrganization(
  db: Database,
  orgId: string,
  patch: UpdateOrganizationInput,
): Promise<Organization> {
  try {
    const [org] = await db
      .update(organizations)
      .set(patch)
      .where(eq(organizations.id, orgId))
      .returning();
    if (!org) throw new AppError(404, 'NOT_FOUND', 'Organisation not found');
    return org;
  } catch (error) {
    if (isUniqueViolation(error, 'organizations_slug_unique')) {
      throw new AppError(409, 'SLUG_TAKEN', 'This address is already used by another organisation');
    }
    throw error;
  }
}
