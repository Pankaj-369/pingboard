import { and, asc, eq, getTableColumns, gt, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { ORG_QUOTAS } from '../../config/constants.js';
import type { Database } from '../../db/client.js';
import { checks, monitors } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import type { OrgEventPublisher } from '../../lib/org-events.js';
import { assertUnderQuota } from '../../lib/quota.js';
import { assertSafeUrl, type UrlSafetyOptions } from '../../lib/url-safety.js';
import type { MonitorScheduler } from '../../worker/scheduler.js';
import { resolveOpenIncident } from '../incidents/service.js';
import { invalidateOrgStatusPage } from '../status/cache.js';
import {
  monitorSettingsSchema,
  type CreateMonitorInput,
  type MonitorSettings,
  type UpdateMonitorInput,
} from './schemas.js';

export type Monitor = typeof monitors.$inferSelect;

/** A monitor plus its last 24 hours, for the dashboard. Both are null without checks. */
export type MonitorWithStats = Monitor & {
  /** Percentage of successful checks, 0–100, two decimals. */
  uptime24h: number | null;
  /** Mean response time in ms, over the checks that got a response (timeouts have none). */
  avgResponseMs24h: number | null;
};

/**
 * What the write operations need besides the database: they also keep the monitor's
 * BullMQ job scheduler in step, and new URLs go through the SSRF guard.
 *
 * The DB write happens first and the scheduler call second. If Redis fails in between,
 * the request errors but the DB change stands; the worker's startup sync repairs the
 * schedulers from the database, which is the source of truth.
 *
 * Each change is also announced as a live event right after the DB write (the publisher
 * never throws), so other tabs and members see it without refetching.
 */
export interface MonitorWriteDeps {
  db: Database;
  scheduler: MonitorScheduler;
  urlSafety: UrlSafetyOptions;
  events: OrgEventPublisher;
  /** For dropping the org's cached public status page after visible changes. */
  redis: Redis;
}

// Tenant isolation: every query below filters on BOTH the monitor id and the org id
// taken from the caller's membership. A monitor id from another org therefore matches
// no row and looks exactly like one that doesn't exist (404), so ids can't be probed.
const inOrg = (orgId: string, monitorId: string) =>
  and(eq(monitors.id, monitorId), eq(monitors.orgId, orgId));

const monitorNotFound = () => new AppError(404, 'NOT_FOUND', 'Monitor not found');

export async function listMonitors(db: Database, orgId: string): Promise<MonitorWithStats[]> {
  // One row per monitor of this org that has checks in the last 24 h. The join keeps the
  // scan to this org's monitors, and each one reads its slice of the
  // (monitor_id, checked_at desc) index. Casts: Postgres returns numeric and bigint as
  // strings in Node, float8 and int4 as numbers.
  const stats = db
    .select({
      monitorId: checks.monitorId,
      uptime24h:
        sql<number>`round(100.0 * count(*) filter (where ${checks.ok}) / count(*), 2)::float8`.as(
          'uptime_24h',
        ),
      avgResponseMs24h: sql<number>`round(avg(${checks.responseTimeMs}))::int`.as(
        'avg_response_ms_24h',
      ),
    })
    .from(checks)
    .innerJoin(monitors, eq(monitors.id, checks.monitorId))
    .where(and(eq(monitors.orgId, orgId), gt(checks.checkedAt, sql`now() - interval '24 hours'`)))
    .groupBy(checks.monitorId)
    .as('stats');

  // Left join: a monitor without recent checks still appears, with null stats.
  return db
    .select({
      ...getTableColumns(monitors),
      uptime24h: stats.uptime24h,
      avgResponseMs24h: stats.avgResponseMs24h,
    })
    .from(monitors)
    .leftJoin(stats, eq(stats.monitorId, monitors.id))
    .where(eq(monitors.orgId, orgId))
    .orderBy(asc(monitors.createdAt), asc(monitors.id));
}

export async function getMonitor(db: Database, orgId: string, monitorId: string): Promise<Monitor> {
  const [monitor] = await db.select().from(monitors).where(inOrg(orgId, monitorId));
  if (!monitor) throw monitorNotFound();
  return monitor;
}

export async function createMonitor(
  { db, scheduler, urlSafety, events }: MonitorWriteDeps,
  orgId: string,
  input: CreateMonitorInput,
): Promise<Monitor> {
  await assertSafeUrl(input.url, urlSafety);
  const [monitor] = await db.transaction(async (tx) => {
    await assertUnderQuota(tx, orgId, monitors, ORG_QUOTAS.monitors, 'monitors');
    return tx
      .insert(monitors)
      .values({ ...input, orgId })
      .returning();
  });
  await events.publish(orgId, [
    { type: 'monitor.created', monitorId: monitor!.id, monitor: monitor! },
  ]);
  await scheduler.schedule(monitor!);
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
  { db, scheduler, urlSafety, events, redis }: MonitorWriteDeps,
  orgId: string,
  monitorId: string,
  patch: UpdateMonitorInput,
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
  await events.publish(orgId, [{ type: 'monitor.updated', monitorId, monitor }]);

  const visibilityChanged = monitor.isPublic !== existing.isPublic;
  const publicRename = monitor.isPublic && monitor.name !== existing.name;
  if (visibilityChanged || publicRename) await invalidateOrgStatusPage(db, redis, orgId);

  // Only the interval lives in the scheduler; every other field is read from the DB at
  // check time. Re-upserting on every rename would also push the next check back.
  if (monitor.intervalSeconds !== existing.intervalSeconds) await scheduler.schedule(monitor);
  return monitor;
}

export async function deleteMonitor(
  { db, scheduler, events, redis }: MonitorWriteDeps,
  orgId: string,
  monitorId: string,
): Promise<void> {
  const [deleted] = await db
    .delete(monitors)
    .where(inOrg(orgId, monitorId))
    .returning({ id: monitors.id, isPublic: monitors.isPublic });
  if (!deleted) throw monitorNotFound();
  await events.publish(orgId, [{ type: 'monitor.deleted', monitorId }]);
  if (deleted.isPublic) await invalidateOrgStatusPage(db, redis, orgId);
  await scheduler.unschedule(monitorId);
}

/**
 * Pauses a monitor and closes its open incident, if any. A paused monitor isn't watched,
 * so the incident can't be followed to a recovery; and resuming starts again from
 * `pending`, where a success never resolves anything and a new outage would collide
 * with the still-open incident (one open incident per monitor).
 *
 * The UPDATE locks the monitor row, so this waits for a check transaction in progress
 * (which holds the same lock) and then sees any incident that check just opened.
 */
export async function pauseMonitor(
  { db, scheduler, events }: MonitorWriteDeps,
  orgId: string,
  monitorId: string,
): Promise<Monitor> {
  const monitor = await db.transaction(async (tx) => {
    const [paused] = await tx
      .update(monitors)
      .set({ isPaused: true, status: 'paused' })
      .where(inOrg(orgId, monitorId))
      .returning();
    if (paused) await resolveOpenIncident(tx, monitorId, new Date());
    return paused;
  });
  if (!monitor) throw monitorNotFound();
  await events.publish(orgId, [{ type: 'monitor.paused', monitorId, monitor }]);
  await scheduler.unschedule(monitorId);
  return monitor;
}

/**
 * Un-pauses a monitor. Its old status is stale after a pause, so it goes back to
 * `pending` with a clean failure count until the next check. Resuming a monitor that
 * isn't paused changes nothing, so a double click can't wipe a real `up`/`down` status.
 */
export async function resumeMonitor(
  { db, scheduler, events }: MonitorWriteDeps,
  orgId: string,
  monitorId: string,
): Promise<Monitor> {
  const [resumed] = await db
    .update(monitors)
    .set({ isPaused: false, status: 'pending', consecutiveFailures: 0 })
    .where(and(inOrg(orgId, monitorId), eq(monitors.isPaused, true)))
    .returning();
  // Not paused (or not found): nothing changed, so leave the schedule alone too.
  if (!resumed) return getMonitor(db, orgId, monitorId);

  await events.publish(orgId, [{ type: 'monitor.resumed', monitorId, monitor: resumed }]);
  await scheduler.schedule(resumed);
  return resumed;
}
