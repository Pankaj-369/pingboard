// What the worker does with one job from the alerts queue: send the alert and record
// the outcome on its alert_deliveries row. Takes plain values (not a BullMQ Job), so
// tests call it directly; worker.ts passes the attempt number from the job.
import { eq } from 'drizzle-orm';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Database } from '../db/client.js';
import { alertChannels, alertDeliveries, incidents, monitors } from '../db/schema.js';
import { buildIncidentNotification } from '../modules/alerts/notification.js';
import { DeliveryError, type Notifier } from '../modules/alerts/notifier.js';
import type { AlertJobData } from './queues.js';

const alertJobDataSchema = z.object({ deliveryId: z.uuid() });

const MAX_ERROR_LENGTH = 500;

export interface AlertProcessorDeps {
  db: Database;
  notifier: Notifier;
  /** Gets one line per attempt. */
  log: Logger;
}

/** Which attempt this is (1-based) out of how many BullMQ will make. */
export interface Attempt {
  number: number;
  max: number;
}

export type AlertOutcome =
  | { status: 'sent'; deliveryId: string }
  | {
      status: 'skipped';
      deliveryId: string;
      reason: 'not_found' | 'already_done' | 'channel_disabled';
    };

/**
 * Sends the delivery. On failure it records the error and the attempt count, marks the
 * delivery `failed` if this was the last attempt, and rethrows so BullMQ schedules the
 * next attempt (with backoff) or gives up.
 */
export async function processAlert(
  { db, notifier, log }: AlertProcessorDeps,
  data: AlertJobData,
  attempt: Attempt,
): Promise<AlertOutcome> {
  const { deliveryId } = alertJobDataSchema.parse(data);
  // One line per attempt with stable fields. Never the channel config (URL, secret) or
  // the free-text error: only its code.
  const logOutcome = (
    channelType: string | null,
    status: 'sent' | 'retrying' | 'failed' | 'skipped',
    extra: { errorCode?: string; reason?: string } = {},
  ) =>
    log[status === 'sent' || status === 'skipped' ? 'info' : 'warn'](
      {
        deliveryId,
        channelType,
        attempt: attempt.number,
        maxAttempts: attempt.max,
        status,
        ...extra,
      },
      'Alert attempt',
    );

  const [row] = await db
    .select({
      status: alertDeliveries.status,
      event: alertDeliveries.event,
      channel: {
        type: alertChannels.type,
        config: alertChannels.config,
        enabled: alertChannels.enabled,
      },
      incident: {
        id: incidents.id,
        startedAt: incidents.startedAt,
        resolvedAt: incidents.resolvedAt,
        cause: incidents.cause,
      },
      monitor: { id: monitors.id, name: monitors.name, url: monitors.url },
    })
    .from(alertDeliveries)
    .innerJoin(alertChannels, eq(alertDeliveries.channelId, alertChannels.id))
    .innerJoin(incidents, eq(alertDeliveries.incidentId, incidents.id))
    .innerJoin(monitors, eq(incidents.monitorId, monitors.id))
    .where(eq(alertDeliveries.id, deliveryId));

  // Channel, incident or monitor deleted since: the delivery row went with it (cascade).
  if (!row) {
    logOutcome(null, 'skipped', { reason: 'not_found' });
    return { status: 'skipped', deliveryId, reason: 'not_found' };
  }
  // Already sent (or given up on): never send the same alert twice on purpose.
  if (row.status !== 'pending') {
    logOutcome(row.channel.type, 'skipped', { reason: 'already_done' });
    return { status: 'skipped', deliveryId, reason: 'already_done' };
  }

  const record = (values: Partial<typeof alertDeliveries.$inferInsert>) =>
    db.update(alertDeliveries).set(values).where(eq(alertDeliveries.id, deliveryId));

  if (!row.channel.enabled) {
    await record({ status: 'failed', lastError: 'Channel was disabled before the alert was sent' });
    logOutcome(row.channel.type, 'skipped', { reason: 'channel_disabled' });
    return { status: 'skipped', deliveryId, reason: 'channel_disabled' };
  }

  try {
    await notifier.send(row.channel, buildIncidentNotification(row.event, row));
  } catch (error) {
    const lastError = (error instanceof Error ? error.message : String(error)).slice(
      0,
      MAX_ERROR_LENGTH,
    );
    const isLastAttempt = attempt.number >= attempt.max;
    await record({
      attempts: attempt.number,
      lastError,
      status: isLastAttempt ? 'failed' : 'pending',
    });
    logOutcome(row.channel.type, isLastAttempt ? 'failed' : 'retrying', {
      errorCode: error instanceof DeliveryError ? error.code : 'UNKNOWN',
    });
    throw error;
  }

  await record({ status: 'sent', attempts: attempt.number, lastError: null });
  logOutcome(row.channel.type, 'sent');
  return { status: 'sent', deliveryId };
}
