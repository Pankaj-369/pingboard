// Keeps one BullMQ job scheduler per active monitor. A job scheduler is a recipe stored
// in Redis ("add a check job for monitor X every N ms"); BullMQ adds the next job each
// time the previous one starts, so we never run our own timers or cron.
import type { Database } from '../db/client.js';
import { monitors } from '../db/schema.js';
import { CHECK_JOB, MAINTENANCE_JOB, type ChecksQueue, type MaintenanceQueue } from './queues.js';

/** The monitor fields the scheduler needs. */
export type SchedulableMonitor = Pick<
  typeof monitors.$inferSelect,
  'id' | 'intervalSeconds' | 'isPaused'
>;

export interface MonitorScheduler {
  /** Creates or updates the monitor's scheduler, or removes it if the monitor is paused. */
  schedule(monitor: SchedulableMonitor): Promise<void>;
  /** Removes the monitor's scheduler (no-op if there is none). */
  unschedule(monitorId: string): Promise<void>;
  /** Makes Redis match the database: used by the worker on startup. */
  syncAll(db: Database): Promise<SyncSummary>;
}

export interface SyncSummary {
  scheduled: number;
  /** Schedulers removed because their monitor no longer exists. */
  removed: number;
}

// Check results live in the `checks` table, so finished jobs are only kept briefly
// for debugging instead of piling up in Redis.
const JOB_OPTIONS = {
  removeOnComplete: { count: 100 },
  removeOnFail: { count: 500 },
};

export function createMonitorScheduler(queue: ChecksQueue): MonitorScheduler {
  async function schedule(monitor: SchedulableMonitor): Promise<void> {
    if (monitor.isPaused) {
      await unschedule(monitor.id);
      return;
    }
    // Keyed by monitor id, so calling this again after an edit replaces the schedule
    // instead of adding a second one. The first job runs straight away.
    await queue.upsertJobScheduler(
      monitor.id,
      { every: monitor.intervalSeconds * 1000 },
      { name: CHECK_JOB, data: { monitorId: monitor.id }, opts: JOB_OPTIONS },
    );
  }

  async function unschedule(monitorId: string): Promise<void> {
    // Stops future jobs. A job already waiting may still run once; the processor
    // skips monitors that are paused or gone.
    await queue.removeJobScheduler(monitorId);
  }

  async function syncAll(db: Database): Promise<SyncSummary> {
    const rows = await db
      .select({
        id: monitors.id,
        intervalSeconds: monitors.intervalSeconds,
        isPaused: monitors.isPaused,
      })
      .from(monitors);

    for (const monitor of rows) await schedule(monitor);

    // Remove schedulers left behind for monitors that no longer exist, e.g. deleted
    // while Redis was unreachable.
    const activeIds = new Set(rows.filter((m) => !m.isPaused).map((m) => m.id));
    const existing = await queue.getJobSchedulers();
    const orphans = existing.filter((scheduler) => !activeIds.has(scheduler.key));
    for (const scheduler of orphans) await queue.removeJobScheduler(scheduler.key);

    return { scheduled: activeIds.size, removed: orphans.length };
  }

  return { schedule, unschedule, syncAll };
}

/**
 * Every day at 00:15 UTC. Not 00:00: a check that started at 23:59:50 is stored with that
 * time but only written up to 30 s later (the longest timeout), and the roll-up must see it.
 */
export const MAINTENANCE_PATTERN = '15 0 * * *';

/**
 * Creates (or updates) the daily maintenance job scheduler. Same idea as the check
 * schedulers, with a cron pattern instead of an interval; upserting it on every worker
 * start is safe because the key is fixed.
 */
export async function scheduleMaintenance(queue: MaintenanceQueue): Promise<void> {
  await queue.upsertJobScheduler(
    MAINTENANCE_JOB,
    { pattern: MAINTENANCE_PATTERN, tz: 'UTC' },
    { name: MAINTENANCE_JOB, data: {}, opts: JOB_OPTIONS },
  );
}
