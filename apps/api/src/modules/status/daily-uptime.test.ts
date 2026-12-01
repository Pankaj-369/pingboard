import { beforeAll, describe, expect, it } from 'vitest';
import { testDb } from '../../../test/db.js';
import { createMonitor, createOrganization } from '../../../test/factories.js';
import { checks, dailyMonitorStats } from '../../db/schema.js';
import { getDailyUptime } from './daily-uptime.js';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date();
const noonUtc = (daysAgo: number) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12) - daysAgo * DAY);
const dateOf = (daysAgo: number) => noonUtc(daysAgo).toISOString().slice(0, 10);

let monitorId: string;
beforeAll(async () => {
  const org = await createOrganization();
  monitorId = (await createMonitor({ orgId: org.id })).id;
});

const rollUp = (daysAgo: number, total: number, ok: number) => ({
  monitorId,
  day: dateOf(daysAgo),
  checks: total,
  okChecks: ok,
  uptimePct: Math.round((10_000 * ok) / total) / 100,
});

describe('getDailyUptime', () => {
  it('reads complete days from the roll-up and today from raw checks', async () => {
    // 80 days ago: raw checks are long gone, only the roll-up is left.
    await testDb.insert(dailyMonitorStats).values(rollUp(80, 4, 3));
    // Yesterday: rolled up AND still raw; the roll-up wins (no double counting).
    await testDb.insert(dailyMonitorStats).values(rollUp(1, 10, 10));
    await testDb.insert(checks).values({ monitorId, checkedAt: noonUtc(1), ok: false });
    // 2 days ago: not rolled up yet (e.g. right after a deploy): raw is used.
    await testDb.insert(checks).values({ monitorId, checkedAt: noonUtc(2), ok: false });
    // Today: raw only, as always.
    await testDb.insert(checks).values([
      { monitorId, checkedAt: new Date(), ok: true },
      { monitorId, checkedAt: new Date(), ok: false },
    ]);

    const days = (await getDailyUptime(testDb, [monitorId], 90)).get(monitorId)!;
    const byDate = new Map(days.map((d) => [d.date, d]));

    expect(days).toHaveLength(90);
    expect(byDate.get(dateOf(80))).toEqual({
      date: dateOf(80),
      uptime: 75,
      checks: 4,
      okChecks: 3,
    });
    expect(byDate.get(dateOf(1))).toEqual({
      date: dateOf(1),
      uptime: 100,
      checks: 10,
      okChecks: 10,
    });
    expect(byDate.get(dateOf(2))).toEqual({ date: dateOf(2), uptime: 0, checks: 1, okChecks: 0 });
    expect(byDate.get(dateOf(0))).toEqual({ date: dateOf(0), uptime: 50, checks: 2, okChecks: 1 });
    // No data stays null, never 100%.
    expect(byDate.get(dateOf(40))).toEqual({
      date: dateOf(40),
      uptime: null,
      checks: 0,
      okChecks: 0,
    });
  });
});
