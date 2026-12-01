import { count, eq } from 'drizzle-orm';
import type { Transaction } from '../db/client.js';
import type { alertChannels, monitors } from '../db/schema.js';
import { organizations } from '../db/schema.js';
import { AppError } from './errors.js';

/**
 * Throws `403 QUOTA_EXCEEDED` if the org already has `limit` rows in `table`. Call it in
 * the transaction that inserts the new row: it locks the org row first, so two requests
 * creating at the same moment are counted one after the other and can't both slip under
 * the limit.
 */
export async function assertUnderQuota(
  tx: Transaction,
  orgId: string,
  table: typeof monitors | typeof alertChannels,
  limit: number,
  noun: string,
): Promise<void> {
  await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .for('update');
  const [row] = await tx.select({ n: count() }).from(table).where(eq(table.orgId, orgId));
  if (row!.n >= limit) {
    throw new AppError(
      403,
      'QUOTA_EXCEEDED',
      `This organisation has reached its limit of ${limit} ${noun}. Delete one to add another.`,
    );
  }
}
