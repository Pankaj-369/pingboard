// What the worker does with one job from the checks queue. Takes plain job data rather
// than a BullMQ Job, so tests call it directly without a queue.
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client.js';
import { checks, monitors } from '../db/schema.js';
import { isForeignKeyViolation } from '../lib/db-errors.js';
import { executeCheck, type CheckResult } from './check-executor.js';
import type { CheckJobData } from './queues.js';

// Job data comes from our own queue, but Redis is still outside the process: validate
// it so a malformed job fails clearly instead of as a confusing database error.
const checkJobDataSchema = z.object({ monitorId: z.uuid() });

export interface CheckProcessorDeps {
  db: Database;
}

export type CheckOutcome =
  | { status: 'checked'; monitorId: string; result: CheckResult }
  | { status: 'skipped'; monitorId: string; reason: 'not_found' | 'paused' };

export async function processCheck(
  { db }: CheckProcessorDeps,
  data: CheckJobData,
): Promise<CheckOutcome> {
  const { monitorId } = checkJobDataSchema.parse(data);

  const [monitor] = await db
    .select({
      url: monitors.url,
      method: monitors.method,
      timeoutMs: monitors.timeoutMs,
      expectedStatus: monitors.expectedStatus,
      isPaused: monitors.isPaused,
    })
    .from(monitors)
    .where(eq(monitors.id, monitorId));

  // Removing a job scheduler doesn't remove a job that is already waiting, so a job can
  // still arrive for a monitor that was just deleted or paused. Skipping is correct.
  if (!monitor) return { status: 'skipped', monitorId, reason: 'not_found' };
  if (monitor.isPaused) return { status: 'skipped', monitorId, reason: 'paused' };

  const checkedAt = new Date();
  const result = await executeCheck(monitor);

  // Both writes or neither: a stored check always matches last_checked_at.
  try {
    await db.transaction(async (tx) => {
      await tx.insert(checks).values({ monitorId, checkedAt, ...result });
      await tx.update(monitors).set({ lastCheckedAt: checkedAt }).where(eq(monitors.id, monitorId));
    });
  } catch (error) {
    // The monitor was deleted while its request was in flight; nothing to record.
    if (isForeignKeyViolation(error)) return { status: 'skipped', monitorId, reason: 'not_found' };
    throw error;
  }

  return { status: 'checked', monitorId, result };
}
