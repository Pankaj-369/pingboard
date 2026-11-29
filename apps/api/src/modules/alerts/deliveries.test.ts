// Creating and queueing alert deliveries, against the real test database and the real
// alerts queue (BullMQ on the test Redis).
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testDb, testRedis } from '../../../test/db.js';
import {
  createAlertChannel,
  createIncident,
  createMonitor,
  createOrganization,
} from '../../../test/factories.js';
import { alertDeliveries } from '../../db/schema.js';
import { createAlertsQueue } from '../../worker/queues.js';
import {
  alertIdempotencyKey,
  createAlertDeliveries,
  createAlertEnqueuer,
  requeuePendingDeliveries,
  type AlertEvent,
} from './deliveries.js';

const silent = pino({ level: 'silent' });
const queue = createAlertsQueue(testRedis);
const enqueuer = createAlertEnqueuer(queue, silent);

beforeEach(async () => {
  await testRedis.flushdb();
});

afterAll(async () => {
  await queue.close();
});

/** An org with a monitor, an incident and the given channels. */
async function setup(channels: { enabled?: boolean }[] = [{}]) {
  const org = await createOrganization();
  const monitor = await createMonitor({ orgId: org.id });
  const incident = await createIncident({ monitorId: monitor.id });
  const created = [];
  for (const { enabled = true } of channels) {
    created.push(await createAlertChannel({ orgId: org.id, enabled }));
  }
  return { orgId: org.id, incident, channels: created };
}

const create = (orgId: string, incidentId: string, type: AlertEvent = 'opened') =>
  testDb.transaction((tx) =>
    createAlertDeliveries(tx, orgId, [{ type, incident: { id: incidentId } }]),
  );

const deliveriesFor = (incidentId: string) =>
  testDb.select().from(alertDeliveries).where(eq(alertDeliveries.incidentId, incidentId));

/** Jobs in the queue that haven't run (there is no worker in these tests). */
const queuedJobs = () => queue.getJobs(['waiting', 'delayed', 'prioritized']);

describe('alertIdempotencyKey', () => {
  it('names one alert (incident, event, channel) without colons, so it works as a BullMQ job id', () => {
    const key = alertIdempotencyKey('inc-1', 'resolved', 'chan-9');

    expect(key).toBe('inc-1_resolved_chan-9');
    expect(key).not.toContain(':');
  });
});

describe('createAlertDeliveries', () => {
  it('creates one pending delivery per enabled channel of the org', async () => {
    const { orgId, incident, channels } = await setup([{}, {}, { enabled: false }]);
    await createAlertChannel({ orgId: (await createOrganization()).id }); // another org's

    const refs = await create(orgId, incident.id);

    const rows = await deliveriesFor(incident.id);
    expect(rows.map((r) => r.channelId).sort()).toEqual([channels[0]!.id, channels[1]!.id].sort());
    expect(rows.every((r) => r.status === 'pending' && r.event === 'opened')).toBe(true);
    expect(refs.map((r) => r.id).sort()).toEqual(rows.map((r) => r.id).sort());
  });

  it('turns a duplicate event into a no-op: one delivery, one queued job', async () => {
    const { orgId, incident } = await setup();

    const first = await create(orgId, incident.id);
    const second = await create(orgId, incident.id);
    await enqueuer.enqueue(first);
    await enqueuer.enqueue(second);

    expect(first).toHaveLength(1);
    expect(second).toEqual([]); // ON CONFLICT DO NOTHING returned nothing new
    expect(await deliveriesFor(incident.id)).toHaveLength(1);
    expect(await queuedJobs()).toHaveLength(1);
  });

  it('treats opened and resolved as different alerts', async () => {
    const { orgId, incident } = await setup();

    await create(orgId, incident.id, 'opened');
    await create(orgId, incident.id, 'resolved');

    expect((await deliveriesFor(incident.id)).map((r) => r.event).sort()).toEqual([
      'opened',
      'resolved',
    ]);
  });
});

describe('createAlertEnqueuer', () => {
  it('queues a job per delivery with the idempotency key as job id and 5 attempts', async () => {
    const { orgId, incident } = await setup();
    const [ref] = await create(orgId, incident.id);

    await enqueuer.enqueue([ref!]);

    const job = await queue.getJob(ref!.idempotencyKey);
    expect(job?.data).toEqual({ deliveryId: ref!.id });
    expect(job?.opts).toMatchObject({
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
    });
  });

  it('queues the same delivery only once, however often it is enqueued', async () => {
    const { orgId, incident } = await setup();
    const refs = await create(orgId, incident.id);

    await enqueuer.enqueue(refs);
    await enqueuer.enqueue(refs);

    expect(await queuedJobs()).toHaveLength(1);
  });

  it('never throws when Redis fails (the delivery stays pending for the startup sweep)', async () => {
    const broken = { addBulk: () => Promise.reject(new Error('Redis down')) };
    const brokenEnqueuer = createAlertEnqueuer(broken as never, silent);

    await expect(
      brokenEnqueuer.enqueue([{ id: 'x', idempotencyKey: 'a_opened_b' }]),
    ).resolves.toBeUndefined();
  });
});

describe('requeuePendingDeliveries', () => {
  it('queues pending deliveries and leaves sent and failed ones alone', async () => {
    // The sweep covers the whole table; start without the earlier tests' deliveries.
    await testDb.delete(alertDeliveries);
    const { orgId, incident } = await setup([{}, {}, {}]);
    const [pending, sent, failed] = await create(orgId, incident.id);
    await testDb
      .update(alertDeliveries)
      .set({ status: 'sent' })
      .where(eq(alertDeliveries.id, sent!.id));
    await testDb
      .update(alertDeliveries)
      .set({ status: 'failed' })
      .where(eq(alertDeliveries.id, failed!.id));

    const count = await requeuePendingDeliveries(testDb, enqueuer);

    expect(count).toBe(1);
    expect((await queuedJobs()).map((job) => job.id)).toEqual([pending!.idempotencyKey]);
  });
});
