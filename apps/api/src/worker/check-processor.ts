// What the worker does with one job from the checks queue. Takes plain job data rather
// than a BullMQ Job, so tests call it directly without a queue.
import { desc, eq } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Dispatcher } from 'undici';
import { z } from 'zod';
import type { Database, Transaction } from '../db/client.js';
import { checks, monitors } from '../db/schema.js';
import type { OrgEvent, OrgEventPublisher } from '../lib/org-events.js';
import {
  createAlertDeliveries,
  type AlertEnqueuer,
  type DeliveryRef,
} from '../modules/alerts/deliveries.js';
import { openIncident, resolveOpenIncident, type Incident } from '../modules/incidents/service.js';
import { executeCheck, type CheckResult } from './check-executor.js';
import { evaluateCheck, type IncidentEvent, type MonitorStatus } from './incident-state.js';
import type { CheckJobData } from './queues.js';

// Job data comes from our own queue, but Redis is still outside the process: validate
// it so a malformed job fails clearly instead of as a confusing database error.
const checkJobDataSchema = z.object({ monitorId: z.uuid() });

export interface CheckProcessorDeps {
  db: Database;
  events: OrgEventPublisher;
  alerts: AlertEnqueuer;
  /** SSRF-guarded connection pool for the HTTP request (createSafeDispatcher). */
  dispatcher: Dispatcher;
  /** Gets one line per check outcome. */
  log: Logger;
}

export interface IncidentChange {
  type: IncidentEvent['type'];
  incident: Incident;
}

type SkipReason = 'not_found' | 'paused';

export type CheckOutcome =
  | {
      status: 'checked';
      monitorId: string;
      result: CheckResult;
      /** Wall time of the whole check, redirects included (also set for failures). */
      durationMs: number;
      monitorStatus: MonitorStatus;
      incidentChanges: IncidentChange[];
    }
  | { status: 'skipped'; monitorId: string; reason: SkipReason };

export async function processCheck(
  { db, events, alerts, dispatcher, log }: CheckProcessorDeps,
  data: CheckJobData,
): Promise<CheckOutcome> {
  const { monitorId } = checkJobDataSchema.parse(data);
  const skipped = (reason: SkipReason): CheckOutcome => {
    log.info({ monitorId, skipped: reason }, 'Check skipped');
    return { status: 'skipped', monitorId, reason };
  };

  // A plain read, outside any transaction: the HTTP request can take up to 30 s and we
  // must not hold a row lock (or a pooled connection) while waiting on someone's site.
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
  if (!monitor) return skipped('not_found');
  if (monitor.isPaused) return skipped('paused');

  const checkedAt = new Date();
  const startedAt = performance.now();
  const result = await executeCheck(monitor, dispatcher);
  const durationMs = Math.round(performance.now() - startedAt);

  const recorded = await db.transaction((tx) => recordCheck(tx, monitorId, checkedAt, result));
  if ('skipped' in recorded) return skipped(recorded.skipped);

  // Only after the commit: a listener or an alert must never announce something that was
  // rolled back. Neither call throws; a delivery that fails to queue stays pending in the
  // database and is queued when the worker next starts.
  await events.publish(recorded.orgId, toOrgEvents(monitorId, recorded, checkedAt, result));
  await alerts.enqueue(recorded.deliveries);

  // One line per check with stable fields, for log search and alerting on our own logs.
  // Only codes: the URL and the free-text error (which can contain host names) stay out.
  const { ok, statusCode, responseTimeMs, errorCode } = result;
  log.info(
    {
      monitorId,
      ok,
      statusCode,
      responseTimeMs,
      errorCode,
      durationMs,
      monitorStatus: recorded.monitorStatus,
    },
    'Check done',
  );

  return {
    status: 'checked',
    monitorId,
    result,
    durationMs,
    monitorStatus: recorded.monitorStatus,
    incidentChanges: recorded.incidentChanges,
  };
}

type Recorded =
  | { skipped: SkipReason }
  | {
      orgId: string;
      monitorStatus: MonitorStatus;
      incidentChanges: IncidentChange[];
      deliveries: DeliveryRef[];
    };

/**
 * Stores the check and applies the state machine, all in one transaction.
 *
 * `SELECT … FOR UPDATE` locks the monitor row until the transaction ends. A second
 * check of the same monitor (e.g. a retried job) waits here and then reads the state
 * this one wrote, so two checks can never both see "up, 2 failures" and both open an
 * incident. The monitor's state, its check row, the incident change and its alert
 * deliveries are committed together or not at all.
 */
async function recordCheck(
  tx: Transaction,
  monitorId: string,
  checkedAt: Date,
  result: CheckResult,
): Promise<Recorded> {
  const [state] = await tx
    .select({
      orgId: monitors.orgId,
      status: monitors.status,
      consecutiveFailures: monitors.consecutiveFailures,
      failureThreshold: monitors.failureThreshold,
      isPaused: monitors.isPaused,
    })
    .from(monitors)
    .where(eq(monitors.id, monitorId))
    .for('update');

  // Deleted or paused while the request was in flight: the result no longer matters.
  if (!state) return { skipped: 'not_found' };
  if (state.isPaused) return { skipped: 'paused' };

  const { nextState, events } = evaluateCheck(state, result);

  const { ok, statusCode, responseTimeMs, error } = result;
  await tx.insert(checks).values({ monitorId, checkedAt, ok, statusCode, responseTimeMs, error });
  await tx
    .update(monitors)
    .set({ ...nextState, lastCheckedAt: checkedAt })
    .where(eq(monitors.id, monitorId));

  const incidentChanges: IncidentChange[] = [];
  for (const event of events) {
    if (event.type === 'opened') {
      const startedAt = await failureStreakStart(tx, monitorId, nextState.consecutiveFailures);
      const incident = await openIncident(tx, monitorId, startedAt, event.cause);
      incidentChanges.push({ type: 'opened', incident });
    } else {
      const incident = await resolveOpenIncident(tx, monitorId, checkedAt);
      if (incident) incidentChanges.push({ type: 'resolved', incident });
    }
  }

  const deliveries = await createAlertDeliveries(tx, state.orgId, incidentChanges);

  return { orgId: state.orgId, monitorStatus: nextState.status, incidentChanges, deliveries };
}

/**
 * When the current failure streak began: the time of its first failed check. The streak is
 * the last `streakLength` checks (the current one included; it was inserted earlier in this
 * transaction). An incident that starts at the check crossing the threshold would leave
 * out the first failures, e.g. two minutes of a three-check outage at a 1-minute interval.
 */
async function failureStreakStart(
  tx: Transaction,
  monitorId: string,
  streakLength: number,
): Promise<Date> {
  const streak = await tx
    .select({ checkedAt: checks.checkedAt })
    .from(checks)
    .where(eq(checks.monitorId, monitorId))
    .orderBy(desc(checks.checkedAt), desc(checks.id))
    .limit(streakLength);
  // Newest first, so the last row is the oldest: the first failure.
  return streak.at(-1)!.checkedAt;
}

function toOrgEvents(
  monitorId: string,
  recorded: { monitorStatus: MonitorStatus; incidentChanges: IncidentChange[] },
  checkedAt: Date,
  result: CheckResult,
): OrgEvent[] {
  const { ok, statusCode, responseTimeMs, error } = result;
  return [
    {
      type: 'check',
      monitorId,
      status: recorded.monitorStatus,
      check: { checkedAt, ok, statusCode, responseTimeMs, error },
    },
    ...recorded.incidentChanges.map(({ type, incident }): OrgEvent => ({
      type: `incident.${type}`,
      monitorId,
      incident,
    })),
  ];
}
