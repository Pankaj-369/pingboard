// Alert deliveries: one row per (incident event × channel), recording whether that alert
// was sent. Rows are created in the same transaction as the incident change, then a job
// is queued per row; the alerts worker sends it and records the outcome.
import { and, eq } from 'drizzle-orm';
import type { Logger } from 'pino';
import { ALERT_RETRY } from '../../config/constants.js';
import type { Database, Transaction } from '../../db/client.js';
import { alertChannels, alertDeliveries } from '../../db/schema.js';
import { ALERT_JOB, type AlertsQueue } from '../../worker/queues.js';

export type AlertEvent = 'opened' | 'resolved';

/** What's needed to queue a delivery: its id, and its idempotency key as the job id. */
export interface DeliveryRef {
  id: string;
  idempotencyKey: string;
}

/**
 * The idempotency key names one alert: "this incident, this event, this channel". The
 * same alert always gets the same key, so creating it twice can't produce two rows
 * (unique index) or two queued jobs (the key is also the BullMQ job id).
 *
 * `_` as separator, not `:`: BullMQ rejects custom job ids containing `:` (it uses `:`
 * in its own Redis keys).
 */
export function alertIdempotencyKey(incidentId: string, event: AlertEvent, channelId: string) {
  return `${incidentId}_${event}_${channelId}`;
}

/**
 * Creates a pending delivery for every incident event × enabled channel of the org.
 * Runs inside the check transaction, so an incident never exists without its alerts
 * being recorded. Returns only the rows actually inserted: an alert that already
 * exists is skipped (ON CONFLICT DO NOTHING) and so isn't queued again.
 */
export async function createAlertDeliveries(
  tx: Transaction,
  orgId: string,
  events: { type: AlertEvent; incident: { id: string } }[],
): Promise<DeliveryRef[]> {
  if (events.length === 0) return [];

  const channels = await tx
    .select({ id: alertChannels.id })
    .from(alertChannels)
    .where(and(eq(alertChannels.orgId, orgId), eq(alertChannels.enabled, true)));
  if (channels.length === 0) return [];

  const rows = events.flatMap(({ type, incident }) =>
    channels.map((channel) => ({
      channelId: channel.id,
      incidentId: incident.id,
      event: type,
      idempotencyKey: alertIdempotencyKey(incident.id, type, channel.id),
    })),
  );

  return tx
    .insert(alertDeliveries)
    .values(rows)
    .onConflictDoNothing({ target: alertDeliveries.idempotencyKey })
    .returning({ id: alertDeliveries.id, idempotencyKey: alertDeliveries.idempotencyKey });
}

export interface AlertEnqueuer {
  /** Never throws: a delivery that fails to queue stays pending and is queued on worker startup. */
  enqueue(deliveries: DeliveryRef[]): Promise<void>;
}

export type AlertRetryOptions = typeof ALERT_RETRY;

export function createAlertEnqueuer(
  queue: AlertsQueue,
  log: Logger,
  retry: AlertRetryOptions = ALERT_RETRY,
): AlertEnqueuer {
  return {
    async enqueue(deliveries) {
      if (deliveries.length === 0) return;
      try {
        // A job id that already exists in the queue is ignored by BullMQ, so queueing
        // the same delivery twice (e.g. on startup) still sends it once.
        await queue.addBulk(
          deliveries.map(({ id, idempotencyKey }) => ({
            name: ALERT_JOB,
            data: { deliveryId: id },
            opts: {
              jobId: idempotencyKey,
              attempts: retry.attempts,
              backoff: retry.backoff,
              removeOnComplete: { count: 1000 },
              removeOnFail: { count: 5000 },
            },
          })),
        );
      } catch (error) {
        log.error({ err: error, count: deliveries.length }, 'Could not queue alert deliveries');
      }
    },
  };
}

/**
 * Queues every delivery still pending in the database. Run on worker startup: it picks
 * up deliveries whose job was never queued (Redis down at the time) or was lost.
 * Deliveries already waiting in the queue are left alone thanks to their job ids.
 */
export async function requeuePendingDeliveries(
  db: Database,
  enqueuer: AlertEnqueuer,
): Promise<number> {
  const pending = await db
    .select({ id: alertDeliveries.id, idempotencyKey: alertDeliveries.idempotencyKey })
    .from(alertDeliveries)
    .where(eq(alertDeliveries.status, 'pending'));
  await enqueuer.enqueue(pending);
  return pending.length;
}
