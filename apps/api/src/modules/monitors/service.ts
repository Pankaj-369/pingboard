import { and, asc, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { monitors } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { checkUrlSafety, type UrlSafetyOptions } from '../../lib/url-safety.js';
import {
  monitorSettingsSchema,
  type CreateMonitorInput,
  type MonitorSettings,
  type UpdateMonitorInput,
} from './schemas.js';

export type Monitor = typeof monitors.$inferSelect;

// Tenant isolation: every query below filters on BOTH the monitor id and the org id
// taken from the caller's membership. A monitor id from another org therefore matches
// no row and looks exactly like one that doesn't exist (404), so ids can't be probed.
const inOrg = (orgId: string, monitorId: string) =>
  and(eq(monitors.id, monitorId), eq(monitors.orgId, orgId));

const monitorNotFound = () => new AppError(404, 'NOT_FOUND', 'Monitor not found');

async function assertSafeUrl(url: string, urlSafety: UrlSafetyOptions): Promise<void> {
  const result = await checkUrlSafety(url, urlSafety);
  if (!result.safe) throw new AppError(400, 'UNSAFE_URL', result.reason);
}

export async function listMonitors(db: Database, orgId: string): Promise<Monitor[]> {
  return db
    .select()
    .from(monitors)
    .where(eq(monitors.orgId, orgId))
    .orderBy(asc(monitors.createdAt), asc(monitors.id));
}

export async function getMonitor(db: Database, orgId: string, monitorId: string): Promise<Monitor> {
  const [monitor] = await db.select().from(monitors).where(inOrg(orgId, monitorId));
  if (!monitor) throw monitorNotFound();
  return monitor;
}

export async function createMonitor(
  db: Database,
  orgId: string,
  input: CreateMonitorInput,
  urlSafety: UrlSafetyOptions,
): Promise<Monitor> {
  await assertSafeUrl(input.url, urlSafety);
  const [monitor] = await db
    .insert(monitors)
    .values({ ...input, orgId })
    .returning();
  return monitor!;
}

/** The user-editable part of a stored monitor, in the shape the schemas use. */
function settingsOf(monitor: Monitor): MonitorSettings {
  const {
    name,
    url,
    method,
    intervalSeconds,
    timeoutMs,
    expectedStatus,
    failureThreshold,
    isPublic,
  } = monitor;
  return {
    name,
    url,
    method,
    intervalSeconds,
    timeoutMs,
    expectedStatus,
    failureThreshold,
    isPublic,
  };
}

/**
 * Applies a partial update. The patch is merged with the stored settings and the
 * result validated as a whole, so e.g. lowering only the interval below the stored
 * timeout is rejected with a 400 instead of failing the DB check constraint.
 */
export async function updateMonitor(
  db: Database,
  orgId: string,
  monitorId: string,
  patch: UpdateMonitorInput,
  urlSafety: UrlSafetyOptions,
): Promise<Monitor> {
  const existing = await getMonitor(db, orgId, monitorId);
  const settings = monitorSettingsSchema.parse({ ...settingsOf(existing), ...patch });

  // Changing the URL is the same as creating a new target, so it gets the same guard.
  if (settings.url !== existing.url) await assertSafeUrl(settings.url, urlSafety);

  const [monitor] = await db
    .update(monitors)
    .set(settings)
    .where(inOrg(orgId, monitorId))
    .returning();
  // Deleted between the read and the write.
  if (!monitor) throw monitorNotFound();
  return monitor;
}

export async function deleteMonitor(db: Database, orgId: string, monitorId: string): Promise<void> {
  const deleted = await db
    .delete(monitors)
    .where(inOrg(orgId, monitorId))
    .returning({ id: monitors.id });
  if (deleted.length === 0) throw monitorNotFound();
}

export async function pauseMonitor(
  db: Database,
  orgId: string,
  monitorId: string,
): Promise<Monitor> {
  const [monitor] = await db
    .update(monitors)
    .set({ isPaused: true, status: 'paused' })
    .where(inOrg(orgId, monitorId))
    .returning();
  if (!monitor) throw monitorNotFound();
  return monitor;
}

/**
 * Un-pauses a monitor. Its old status is stale after a pause, so it goes back to
 * `pending` with a clean failure count until the next check. Resuming a monitor that
 * isn't paused changes nothing, so a double click can't wipe a real `up`/`down` status.
 */
export async function resumeMonitor(
  db: Database,
  orgId: string,
  monitorId: string,
): Promise<Monitor> {
  const [monitor] = await db
    .update(monitors)
    .set({ isPaused: false, status: 'pending', consecutiveFailures: 0 })
    .where(and(inOrg(orgId, monitorId), eq(monitors.isPaused, true)))
    .returning();
  return monitor ?? getMonitor(db, orgId, monitorId);
}
