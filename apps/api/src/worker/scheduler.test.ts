// Runs against the real BullMQ queue in the test Redis, so it checks what is actually
// stored, not what we hope BullMQ does.
import { beforeEach, describe, expect, it } from 'vitest';
import { testChecksQueue, testDb, testRedis } from '../../test/db.js';
import { createMonitor, createOrganization } from '../../test/factories.js';
import { createMonitorScheduler } from './scheduler.js';

const queue = testChecksQueue;
const scheduler = createMonitorScheduler(queue);

const monitor = (
  overrides: { id?: string; intervalSeconds?: number; isPaused?: boolean } = {},
) => ({
  id: '11111111-1111-4111-8111-111111111111',
  intervalSeconds: 60,
  isPaused: false,
  ...overrides,
});

const schedulerIds = async () => (await queue.getJobSchedulers()).map((s) => s.key).sort();

beforeEach(async () => {
  await testRedis.flushdb();
});

describe('schedule', () => {
  it('creates a scheduler keyed by monitor id with the interval in ms', async () => {
    await scheduler.schedule(monitor({ intervalSeconds: 30 }));

    const stored = await queue.getJobScheduler(monitor().id);
    expect(stored).toMatchObject({ key: monitor().id, every: 30_000, name: 'check' });
    expect(stored?.template?.data).toEqual({ monitorId: monitor().id });
  });

  it('queues the first check straight away', async () => {
    await scheduler.schedule(monitor());

    const [job] = await queue.getJobs(['waiting']);
    expect(job?.name).toBe('check');
    expect(job?.data).toEqual({ monitorId: monitor().id });
  });

  it('replaces the schedule when called again, without duplicating it', async () => {
    await scheduler.schedule(monitor({ intervalSeconds: 60 }));
    await scheduler.schedule(monitor({ intervalSeconds: 300 }));

    expect(await schedulerIds()).toEqual([monitor().id]);
    expect((await queue.getJobScheduler(monitor().id))?.every).toBe(300_000);
    expect(await queue.getJobCountByTypes('waiting', 'delayed')).toBe(1);
  });

  it('removes the scheduler for a paused monitor', async () => {
    await scheduler.schedule(monitor());
    await scheduler.schedule(monitor({ isPaused: true }));

    expect(await schedulerIds()).toEqual([]);
  });
});

describe('unschedule', () => {
  it('removes the scheduler, and does nothing if there is none', async () => {
    await scheduler.schedule(monitor());

    await scheduler.unschedule(monitor().id);
    await scheduler.unschedule(monitor().id);

    expect(await schedulerIds()).toEqual([]);
  });
});

describe('syncAll', () => {
  it('makes Redis match the database', async () => {
    const orgId = (await createOrganization()).id;
    const active = await createMonitor({ orgId, intervalSeconds: 120 });
    const paused = await createMonitor({ orgId, isPaused: true, status: 'paused' });
    // Stale state in Redis: a paused monitor still scheduled, and a deleted monitor.
    await scheduler.schedule({ ...paused, isPaused: false });
    await scheduler.schedule(monitor({ id: '22222222-2222-4222-8222-222222222222' }));

    const summary = await scheduler.syncAll(testDb);

    expect(await schedulerIds()).toEqual([active.id]);
    expect((await queue.getJobScheduler(active.id))?.every).toBe(120_000);
    expect(summary).toEqual({ scheduled: 1, removed: 1 });
  });
});
