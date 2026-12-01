import { eq, sql } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDb, testRedis } from '../../test/db.js';
import {
  createAlertChannel,
  createAlertDelivery,
  createIncident,
  createMonitor,
  createOrganization,
  createUser,
} from '../../test/factories.js';
import { alertDeliveries, checks, dailyMonitorStats, refreshTokens } from '../db/schema.js';
import {
  deleteOldChecks,
  processMaintenance,
  RETENTION,
  rollUpCompleteDays,
} from './maintenance.js';
import { createMaintenanceQueue } from './queues.js';
import { MAINTENANCE_PATTERN, scheduleMaintenance } from './scheduler.js';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date();
/** Noon UTC, `daysAgo` days before today (UTC). */
const noonUtc = (daysAgo: number) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12) - daysAgo * DAY);
const dateOf = (daysAgo: number) => noonUtc(daysAgo).toISOString().slice(0, 10);

let orgId: string;
beforeAll(async () => {
  orgId = (await createOrganization()).id;
});

const statsOf = (monitorId: string) =>
  testDb
    .select()
    .from(dailyMonitorStats)
    .where(eq(dailyMonitorStats.monitorId, monitorId))
    .orderBy(dailyMonitorStats.day);

const rawCount = async (monitorId: string) =>
  (await testDb.select().from(checks).where(eq(checks.monitorId, monitorId))).length;

describe('rollUpCompleteDays', () => {
  it('computes exact daily numbers, including p95 and days with failures', async () => {
    const monitor = await createMonitor({ orgId });
    const twoDaysAgo = noonUtc(2);
    await testDb.insert(checks).values([
      // 18 successes at 10, 20, …, 180 ms.
      ...Array.from({ length: 18 }, (_, i) => ({
        monitorId: monitor.id,
        checkedAt: new Date(twoDaysAgo.getTime() + i * 60_000),
        ok: true,
        statusCode: 200,
        responseTimeMs: (i + 1) * 10,
      })),
      // A failure with a response (500 after 200 ms) and one without (timeout).
      {
        monitorId: monitor.id,
        checkedAt: twoDaysAgo,
        ok: false,
        statusCode: 500,
        responseTimeMs: 200,
      },
      {
        monitorId: monitor.id,
        checkedAt: twoDaysAgo,
        ok: false,
        error: 'Timed out after 10000 ms',
      },
      // Yesterday: down all day, no response at all.
      { monitorId: monitor.id, checkedAt: noonUtc(1), ok: false, error: 'Connection refused' },
      { monitorId: monitor.id, checkedAt: noonUtc(1), ok: false, error: 'Connection refused' },
      // Today: never rolled up, the day isn't over.
      { monitorId: monitor.id, checkedAt: new Date(), ok: true, responseTimeMs: 5 },
    ]);

    await rollUpCompleteDays(testDb);

    expect(await statsOf(monitor.id)).toEqual([
      {
        monitorId: monitor.id,
        day: dateOf(2),
        checks: 20,
        okChecks: 18,
        uptimePct: 90,
        // 19 response times: 10…180 and 200. Mean 1910 / 19 = 100.53.
        avgResponseMs: 101,
        // percentile_cont: position 0.95 × 18 = 17.1, between 180 and 200 → 182.
        p95ResponseMs: 182,
      },
      {
        monitorId: monitor.id,
        day: dateOf(1),
        checks: 2,
        okChecks: 0,
        uptimePct: 0,
        avgResponseMs: null,
        p95ResponseMs: null,
      },
    ]);
  });

  it('is idempotent: a second run writes nothing and changes nothing', async () => {
    const monitor = await createMonitor({ orgId });
    await testDb.insert(checks).values({ monitorId: monitor.id, checkedAt: noonUtc(3), ok: true });

    await rollUpCompleteDays(testDb);
    const first = await statsOf(monitor.id);

    expect(await rollUpCompleteDays(testDb)).toBe(0);
    expect(await statsOf(monitor.id)).toEqual(first);
  });
});

describe('deleteOldChecks', () => {
  const oldDay = RETENTION.checksDays + 5;

  it('never deletes a day that was not rolled up', async () => {
    const monitor = await createMonitor({ orgId });
    await testDb
      .insert(checks)
      .values({ monitorId: monitor.id, checkedAt: noonUtc(oldDay), ok: true });

    expect(await deleteOldChecks(testDb)).toBe(0);
    expect(await rawCount(monitor.id)).toBe(1);
  });

  it('deletes rolled-up days past the window, in batches, and keeps recent ones', async () => {
    const monitor = await createMonitor({ orgId });
    // More rows than one batch, all on one old day.
    const rows = RETENTION.batchSize + 1;
    await testDb.execute(sql`
      insert into checks (monitor_id, checked_at, ok)
      select ${monitor.id}, ${noonUtc(oldDay).toISOString()}::timestamptz, true
      from generate_series(1, ${rows})
    `);
    // The last day still inside the window: rolled up, but kept.
    await testDb
      .insert(checks)
      .values({ monitorId: monitor.id, checkedAt: noonUtc(RETENTION.checksDays - 1), ok: true });
    await rollUpCompleteDays(testDb);

    await deleteOldChecks(testDb);

    expect(await rawCount(monitor.id)).toBe(1);
    // The roll-up stays, so the old day is still known.
    expect((await statsOf(monitor.id)).map((s) => [s.day, s.checks])).toEqual([
      [dateOf(oldDay), rows],
      [dateOf(RETENTION.checksDays - 1), 1],
    ]);
  });
});

describe('processMaintenance', () => {
  it('rolls up, then deletes old checks, tokens and deliveries, and logs the counts', async () => {
    const monitor = await createMonitor({ orgId });
    await testDb
      .insert(checks)
      .values({ monitorId: monitor.id, checkedAt: noonUtc(RETENTION.checksDays + 2), ok: true });

    const user = await createUser();
    const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
    const token = (name: string, values: { expiresAt: Date; revokedAt?: Date }) => ({
      userId: user.id,
      tokenHash: `${name}:${user.id}`,
      ...values,
    });
    await testDb
      .insert(refreshTokens)
      .values([
        token('expired-long-ago', { expiresAt: daysAgo(31) }),
        token('revoked-long-ago', { expiresAt: daysAgo(-5), revokedAt: daysAgo(31) }),
        token('expired-recently', { expiresAt: daysAgo(29) }),
        token('active', { expiresAt: daysAgo(-7) }),
      ]);

    const incident = await createIncident({ monitorId: monitor.id });
    const channel = await createAlertChannel({ orgId });
    await createAlertDelivery({
      channelId: channel.id,
      incidentId: incident.id,
      event: 'opened',
      createdAt: daysAgo(91),
    });
    await createAlertDelivery({
      channelId: channel.id,
      incidentId: incident.id,
      event: 'resolved',
      createdAt: daysAgo(89),
    });

    const lines: string[] = [];
    const log = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const summary = await processMaintenance({ db: testDb, log });

    expect(summary.checksDeleted).toBeGreaterThanOrEqual(1);
    expect(await rawCount(monitor.id)).toBe(0);
    expect(await statsOf(monitor.id)).toHaveLength(1);

    const tokens = await testDb
      .select({ hash: refreshTokens.tokenHash })
      .from(refreshTokens)
      .where(eq(refreshTokens.userId, user.id));
    expect(tokens.map((t) => t.hash.split(':')[0]).sort()).toEqual(['active', 'expired-recently']);

    const deliveries = await testDb
      .select({ event: alertDeliveries.event })
      .from(alertDeliveries)
      .where(eq(alertDeliveries.channelId, channel.id));
    expect(deliveries).toEqual([{ event: 'resolved' }]);

    const logged = JSON.parse(lines.at(-1)!) as Record<string, unknown>;
    expect(logged).toMatchObject({
      msg: 'Daily maintenance done',
      refreshTokensDeleted: 2,
      alertDeliveriesDeleted: 1,
      checksDeleted: summary.checksDeleted,
      daysRolledUp: summary.daysRolledUp,
    });
  });
});

describe('scheduleMaintenance', () => {
  const queue = createMaintenanceQueue(testRedis);
  afterAll(() => queue.close());

  it('creates one daily job scheduler, and upserting again does not add another', async () => {
    await scheduleMaintenance(queue);
    await scheduleMaintenance(queue);

    const schedulers = await queue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({ pattern: MAINTENANCE_PATTERN, tz: 'UTC' });
  });
});
