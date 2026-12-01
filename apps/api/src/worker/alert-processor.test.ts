// The alert processor against the real test database, a local HTTP server as the
// webhook receiver, and (in the last test) a real BullMQ worker doing the retries.
import { Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testDb, testLog, testNotifier, testRedis } from '../../test/db.js';
import {
  createAlertChannel,
  createIncident,
  createMonitor,
  createOrganization,
} from '../../test/factories.js';
import { startTestServer, type TestServer } from '../../test/http-server.js';
import { alertDeliveries } from '../db/schema.js';
import {
  alertIdempotencyKey,
  createAlertEnqueuer,
  type AlertEvent,
} from '../modules/alerts/deliveries.js';
import { processAlert } from './alert-processor.js';
import { ALERTS_QUEUE, createAlertsQueue, type AlertJobData } from './queues.js';

let server: TestServer;
const deps = { db: testDb, notifier: testNotifier, log: testLog };
const firstOfFive = { number: 1, max: 5 };

beforeAll(async () => {
  server = await startTestServer();
});

afterAll(async () => {
  await server.close();
});

/** A delivery for a webhook channel pointing at `path` on the test server. */
async function createDelivery(path: string, event: AlertEvent = 'opened', enabled = true) {
  const org = await createOrganization();
  const monitor = await createMonitor({ orgId: org.id, name: 'Shop', url: 'https://shop.example' });
  const incident = await createIncident({ monitorId: monitor.id, cause: 'Connection refused' });
  const channel = await createAlertChannel({
    orgId: org.id,
    enabled,
    config: { url: `${server.url}${path}`, secret: 'whsec_processor' },
  });
  const [delivery] = await testDb
    .insert(alertDeliveries)
    .values({
      channelId: channel.id,
      incidentId: incident.id,
      event,
      idempotencyKey: alertIdempotencyKey(incident.id, event, channel.id),
    })
    .returning();
  return { delivery: delivery!, incident, monitor };
}

const storedDelivery = async (id: string) =>
  (await testDb.select().from(alertDeliveries).where(eq(alertDeliveries.id, id)))[0]!;

describe('processAlert', () => {
  it('sends the incident alert and marks the delivery sent', async () => {
    const { delivery, incident, monitor } = await createDelivery('/status/200');

    const outcome = await processAlert(deps, { deliveryId: delivery.id }, firstOfFive);

    expect(outcome).toEqual({ status: 'sent', deliveryId: delivery.id });
    expect(await storedDelivery(delivery.id)).toMatchObject({
      status: 'sent',
      attempts: 1,
      lastError: null,
    });
    const payload = JSON.parse(server.requests.at(-1)!.body) as Record<string, unknown>;
    expect(payload).toMatchObject({
      event: 'incident.opened',
      text: '🔴 Shop is DOWN: Connection refused (https://shop.example)',
      monitor: { id: monitor.id, name: 'Shop' },
      incident: { id: incident.id, cause: 'Connection refused' },
    });
  });

  it('records a failed attempt, keeps the delivery pending and rethrows (so BullMQ retries)', async () => {
    const { delivery } = await createDelivery('/status/503');

    await expect(
      processAlert(deps, { deliveryId: delivery.id }, { number: 2, max: 5 }),
    ).rejects.toThrow('Webhook responded with status 503');

    expect(await storedDelivery(delivery.id)).toMatchObject({
      status: 'pending',
      attempts: 2,
      lastError: 'Webhook responded with status 503',
    });
  });

  it('marks the delivery failed when the last attempt fails', async () => {
    const { delivery } = await createDelivery('/status/503');

    await expect(
      processAlert(deps, { deliveryId: delivery.id }, { number: 5, max: 5 }),
    ).rejects.toThrow();

    expect(await storedDelivery(delivery.id)).toMatchObject({ status: 'failed', attempts: 5 });
  });

  it('never sends a delivery twice', async () => {
    const { delivery } = await createDelivery('/status/200');
    await processAlert(deps, { deliveryId: delivery.id }, firstOfFive);
    const requestsBefore = server.requests.length;

    const again = await processAlert(deps, { deliveryId: delivery.id }, firstOfFive);

    expect(again).toEqual({ status: 'skipped', deliveryId: delivery.id, reason: 'already_done' });
    expect(server.requests).toHaveLength(requestsBefore);
  });

  it('does not send to a channel disabled after the alert was created', async () => {
    const { delivery } = await createDelivery('/status/200', 'opened', false);
    const requestsBefore = server.requests.length;

    const outcome = await processAlert(deps, { deliveryId: delivery.id }, firstOfFive);

    expect(outcome).toMatchObject({ status: 'skipped', reason: 'channel_disabled' });
    expect(await storedDelivery(delivery.id)).toMatchObject({ status: 'failed' });
    expect(server.requests).toHaveLength(requestsBefore);
  });

  it('skips a delivery that no longer exists (channel or incident deleted)', async () => {
    const deliveryId = '55555555-5555-4555-8555-555555555555';

    expect(await processAlert(deps, { deliveryId }, firstOfFive)).toEqual({
      status: 'skipped',
      deliveryId,
      reason: 'not_found',
    });
  });
});

describe('alerts queue with retries (real BullMQ worker)', () => {
  const queue = createAlertsQueue(testRedis);
  // Same 5 attempts as production, with a 10 ms backoff instead of 30 s.
  const enqueuer = createAlertEnqueuer(queue, pino({ level: 'silent' }), {
    attempts: 5,
    backoff: { type: 'exponential', delay: 10 },
  });
  // A worker needs its own blocking connection (maxRetriesPerRequest: null).
  const workerConnection = testRedis.duplicate({ maxRetriesPerRequest: null });
  let worker: Worker<AlertJobData>;

  beforeEach(async () => {
    await testRedis.flushdb();
  });

  afterAll(async () => {
    await worker?.close();
    await queue.close();
    await workerConnection.quit();
  });

  it('retries a failing webhook and marks the delivery failed after 5 attempts', async () => {
    const { delivery } = await createDelivery('/status/500');
    worker = new Worker<AlertJobData>(
      ALERTS_QUEUE,
      (job) =>
        processAlert(deps, job.data, { number: job.attemptsMade + 1, max: job.opts.attempts ?? 1 }),
      { connection: workerConnection },
    );

    await enqueuer.enqueue([delivery]);

    await vi.waitFor(
      async () => expect((await storedDelivery(delivery.id)).status).toBe('failed'),
      { timeout: 10_000, interval: 50 },
    );
    expect(await storedDelivery(delivery.id)).toMatchObject({
      attempts: 5,
      lastError: 'Webhook responded with status 500',
    });
    const job = await queue.getJob(delivery.idempotencyKey);
    expect(await job?.getState()).toBe('failed');
    expect(server.requests.filter((r) => r.path === '/status/500')).toHaveLength(5);
  }, 15_000);
});
