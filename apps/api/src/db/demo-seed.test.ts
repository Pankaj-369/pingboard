// The demo seed: safe to re-run, leaves other data alone, its roll-ups match its raw
// checks, and the account it creates can read but not change anything.
import { count, eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/app.js';
import { testChecksQueue, testDb, testScheduler } from '../../test/db.js';
import {
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../test/factories.js';
import {
  assertDemoSeedAllowed,
  DEMO_ORG,
  deriveIncidents,
  generateHistory,
  seedDemo,
  seededRandom,
  type DemoSeedResult,
} from './demo-seed.js';
import {
  alertChannels,
  alertDeliveries,
  checks,
  dailyMonitorStats,
  incidents,
  monitors,
  organizations,
  users,
} from './schema.js';

const email = 'demo-viewer@example.com';
const password = 'demo-password-for-tests';
const now = new Date('2026-11-20T10:02:00Z');

describe('assertDemoSeedAllowed', () => {
  it('refuses production unless ALLOW_DEMO_SEED=true', () => {
    expect(() => assertDemoSeedAllowed('production', false)).toThrow(/ALLOW_DEMO_SEED=true/);
    expect(() => assertDemoSeedAllowed('production', true)).not.toThrow();
    expect(() => assertDemoSeedAllowed('development', false)).not.toThrow();
  });
});

describe('generated history', () => {
  const spec = {
    name: 'Demo: test',
    url: 'https://example.com/',
    baseMs: 100,
    outages: [{ daysAgo: 3, hours: 1 }],
  };

  it('is the same every run', () => {
    expect(seededRandom(7)()).toBe(seededRandom(7)());
    expect(generateHistory(spec, 42, now)).toEqual(generateHistory(spec, 42, now));
  });

  it('opens an incident at the first failure of the streak, resolved by the next success', () => {
    const history = generateHistory(spec, 42, now);
    const failures = history.filter((c) => !c.ok);
    const { incidents: found } = deriveIncidents(history);

    expect(found).toHaveLength(1);
    expect(found[0]!.startedAt).toEqual(failures[0]!.checkedAt);
    expect(found[0]!.resolvedAt).toEqual(
      history.find((c, i) => c.ok && i > 0 && !history[i - 1]!.ok)!.checkedAt,
    );
    expect(found[0]!.cause).toMatch(/503/);
  });
});

describe('seedDemo', () => {
  let first: DemoSeedResult;
  let second: DemoSeedResult;
  let otherMonitorId: string;

  beforeAll(async () => {
    // Someone else's data, which the seed must not touch (not even roll it up).
    const other = await createOrganization();
    otherMonitorId = (await createMonitor({ orgId: other.id })).id;
    await testDb.insert(checks).values({
      monitorId: otherMonitorId,
      checkedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000),
      ok: true,
    });

    first = await seedDemo(testDb, testScheduler, { email, password, now });
    second = await seedDemo(testDb, testScheduler, { email, password, now });
  });

  it('runs twice without duplicates', async () => {
    const [orgs] = await testDb
      .select({ n: count() })
      .from(organizations)
      .where(eq(organizations.slug, DEMO_ORG.slug));
    const [accounts] = await testDb
      .select({ n: count() })
      .from(users)
      .where(eq(users.email, email));
    const demoMonitors = await testDb
      .select()
      .from(monitors)
      .where(eq(monitors.orgId, second.orgId));

    expect(orgs!.n).toBe(1);
    expect(accounts!.n).toBe(1);
    expect(second.userId).toBe(first.userId);
    expect(demoMonitors).toHaveLength(4);
    expect(demoMonitors.every((m) => m.name.startsWith('Demo: '))).toBe(true);
    // The first run's monitors (and with them their checks) are gone.
    const [leftover] = await testDb
      .select({ n: count() })
      .from(checks)
      .where(inArray(checks.monitorId, first.monitorIds));
    expect(leftover!.n).toBe(0);
    expect(second.checks).toBe(first.checks);
  });

  it('leaves other organisations alone', async () => {
    const [other] = await testDb.select().from(monitors).where(eq(monitors.id, otherMonitorId));
    const otherStats = await testDb
      .select()
      .from(dailyMonitorStats)
      .where(eq(dailyMonitorStats.monitorId, otherMonitorId));

    expect(other).toBeDefined();
    expect(otherStats).toHaveLength(0);
  });

  it('creates two resolved incidents, a slow period and a paused monitor', async () => {
    const byName = new Map(
      (await testDb.select().from(monitors).where(eq(monitors.orgId, second.orgId))).map((m) => [
        m.name,
        m,
      ]),
    );
    const api = byName.get('Demo: API')!;
    const apiIncidents = await testDb
      .select()
      .from(incidents)
      .where(eq(incidents.monitorId, api.id));
    expect(apiIncidents).toHaveLength(2);
    expect(apiIncidents.every((i) => i.resolvedAt !== null)).toBe(true);
    expect(second.incidents).toBe(2);

    const checkoutStats = await testDb
      .select()
      .from(dailyMonitorStats)
      .where(eq(dailyMonitorStats.monitorId, byName.get('Demo: Checkout')!.id));
    const averages = checkoutStats.map((s) => s.avgResponseMs!);
    expect(Math.max(...averages)).toBeGreaterThan(3 * Math.min(...averages));

    const legacy = byName.get('Demo: Legacy dashboard')!;
    expect(legacy).toMatchObject({ isPaused: true, status: 'paused' });
    expect(await testChecksQueue.getJobScheduler(legacy.id)).toBeUndefined();
    expect(await testChecksQueue.getJobScheduler(api.id)).toBeDefined();

    const deliveries = await testDb
      .select({ status: alertDeliveries.status })
      .from(alertDeliveries)
      .innerJoin(alertChannels, eq(alertChannels.id, alertDeliveries.channelId))
      .where(eq(alertChannels.orgId, second.orgId));
    expect(deliveries).toHaveLength(4); // opened + resolved, for each incident
  });

  it('has a roll-up for every complete day that matches the raw checks', async () => {
    const mismatches = await testDb.execute(sql`
      select s.monitor_id, s.day
      from daily_monitor_stats s
      join lateral (
        select count(*)::int as n, (count(*) filter (where ok))::int as ok_n
        from checks c
        where c.monitor_id = s.monitor_id and (c.checked_at at time zone 'utc')::date = s.day
      ) raw on true
      where s.monitor_id = any(array[${sql.join(
        second.monitorIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[])
        and (raw.n <> s.checks or raw.ok_n <> s.ok_checks)
    `);
    const [stats] = await testDb
      .select({ n: count() })
      .from(dailyMonitorStats)
      .where(inArray(dailyMonitorStats.monitorId, second.monitorIds));

    expect(mismatches.rows).toEqual([]);
    expect(stats!.n).toBeGreaterThan(100); // ~30 complete days × 4 monitors
  });

  it('refuses to take over a real account or a real organisation', async () => {
    const realOrg = await createOrganization();
    const real = await createUser({ email: 'real-person@example.com' });
    await createMembership({ userId: real.id, orgId: realOrg.id, role: 'owner' });

    await expect(
      seedDemo(testDb, testScheduler, { email: real.email, password, now }),
    ).rejects.toThrow(/real account/);

    await createMembership({ userId: real.id, orgId: second.orgId, role: 'owner' });
    await expect(seedDemo(testDb, testScheduler, { email, password, now })).rejects.toThrow(
      /real organisation/,
    );
    // Neither refusal changed anything.
    const [demoOrg] = await testDb
      .select()
      .from(organizations)
      .where(eq(organizations.id, second.orgId));
    expect(demoOrg).toBeDefined();
    await testDb.delete(organizations).where(eq(organizations.id, second.orgId));
  });
});

describe('the demo account is read-only', () => {
  const app = buildTestApp();
  let orgId: string;
  let monitorId: string;
  let channelId: string;
  let auth: { Authorization: string };

  beforeAll(async () => {
    const seeded = await seedDemo(testDb, testScheduler, {
      email: 'readonly@example.com',
      password,
      now,
    });
    orgId = seeded.orgId;
    monitorId = seeded.monitorIds[0]!;
    [{ id: channelId }] = (await testDb
      .select({ id: alertChannels.id })
      .from(alertChannels)
      .where(eq(alertChannels.orgId, orgId))) as [{ id: string }];

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'readonly@example.com', password });
    expect(login.status).toBe(200);
    auth = { Authorization: `Bearer ${(login.body as { accessToken: string }).accessToken}` };
  });

  it('can read monitors, checks, incidents and alert channels', async () => {
    for (const path of [
      `/api/orgs/${orgId}/monitors`,
      `/api/orgs/${orgId}/monitors/${monitorId}`,
      `/api/orgs/${orgId}/monitors/${monitorId}/checks`,
      `/api/orgs/${orgId}/incidents`,
      `/api/orgs/${orgId}/alert-channels`,
      `/api/orgs/${orgId}/alert-deliveries`,
    ]) {
      expect((await request(app).get(path).set(auth)).status, path).toBe(200);
    }
  });

  it('gets 403 on every change to monitors and alert channels', async () => {
    const monitorBody = { name: 'Nope', url: 'https://example.com/' };
    const channelBody = { type: 'email', name: 'Nope', config: { to: 'nope@example.com' } };
    const attempts = [
      request(app).post(`/api/orgs/${orgId}/monitors`).send(monitorBody),
      request(app).patch(`/api/orgs/${orgId}/monitors/${monitorId}`).send({ name: 'Nope' }),
      request(app).delete(`/api/orgs/${orgId}/monitors/${monitorId}`),
      request(app).post(`/api/orgs/${orgId}/monitors/${monitorId}/pause`),
      request(app).post(`/api/orgs/${orgId}/alert-channels`).send(channelBody),
      request(app).patch(`/api/orgs/${orgId}/alert-channels/${channelId}`).send({ name: 'Nope' }),
      request(app).delete(`/api/orgs/${orgId}/alert-channels/${channelId}`),
      request(app).post(`/api/orgs/${orgId}/alert-channels/${channelId}/test`),
      request(app).patch(`/api/orgs/${orgId}`).send({ name: 'Nope' }),
    ];
    for (const [i, attempt] of attempts.entries()) {
      expect((await attempt.set(auth)).status, `attempt #${i}`).toBe(403);
    }
    const [monitor] = await testDb.select().from(monitors).where(eq(monitors.id, monitorId));
    expect(monitor).toMatchObject({ name: 'Demo: Website', isPaused: false });
  });
});
