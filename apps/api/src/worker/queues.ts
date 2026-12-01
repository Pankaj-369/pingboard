import { Queue, type ConnectionOptions } from 'bullmq';

/** The queue every monitor check goes through. API and worker must use the same name. */
export const CHECKS_QUEUE = 'checks';

/** The job name on every check job. Scheduler-made jobs get generated ids, so we tag them by name. */
export const CHECK_JOB = 'check';

/**
 * A check job only carries the monitor id. The processor loads the monitor fresh from
 * the database, so edits to the URL, timeout etc. apply to the very next check without
 * touching the job scheduler.
 */
export interface CheckJobData {
  monitorId: string;
}

// Job names stay plain strings: BullMQ types the scheduler id with the same type as the
// job name, so narrowing names to 'check' would reject monitor ids as scheduler ids.
export type ChecksQueue = Queue<CheckJobData, void>;

export function createChecksQueue(connection: ConnectionOptions): ChecksQueue {
  return new Queue<CheckJobData, void>(CHECKS_QUEUE, { connection });
}

/** Alert deliveries (webhooks, emails). Separate from checks so a slow mail server never delays checks. */
export const ALERTS_QUEUE = 'alerts';
export const ALERT_JOB = 'alert';

/** Like check jobs, an alert job carries only an id; the processor loads the rest. */
export interface AlertJobData {
  deliveryId: string;
}

export type AlertsQueue = Queue<AlertJobData, unknown>;

export function createAlertsQueue(connection: ConnectionOptions): AlertsQueue {
  return new Queue<AlertJobData, unknown>(ALERTS_QUEUE, { connection });
}

/** Housekeeping: the daily roll-up and retention job. One job a day, never concurrent. */
export const MAINTENANCE_QUEUE = 'maintenance';
export const MAINTENANCE_JOB = 'daily-maintenance';

export type MaintenanceQueue = Queue<Record<string, never>, unknown>;

export function createMaintenanceQueue(connection: ConnectionOptions): MaintenanceQueue {
  return new Queue<Record<string, never>, unknown>(MAINTENANCE_QUEUE, { connection });
}
