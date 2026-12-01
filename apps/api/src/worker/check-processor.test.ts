// The processor against the real test database and a local HTTP server.
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testDb, testDispatcher, testLog, testPool } from '../../test/db.js';
import { createAlertChannel, createMonitor, createOrganization } from '../../test/factories.js';
import { startTestServer, type TestServer } from '../../test/http-server.js';
import { alertDeliveries, checks, incidents, monitors } from '../db/schema.js';
import type { OrgEvent, OrgEventPublisher } from '../lib/org-events.js';
import type { AlertEnqueuer, DeliveryRef } from '../modules/alerts/deliveries.js';
import { processCheck } from './check-processor.js';

let server: TestServer;
let orgId: string;

/** Records what would have been published to Redis. */
let published: { orgId: string; event: OrgEvent }[];
const events: OrgEventPublisher = {
  publish(orgId, list) {
    published.push(...list.map((event) => ({ orgId, event })));
    return Promise.resolve();
  },
};
/** Records the deliveries that would have been queued. */
let queued: DeliveryRef[];
const alerts: AlertEnqueuer = {
  enqueue(deliveries) {
    queued.push(...deliveries);
    return Promise.resolve();
  },
};
const deps = { db: testDb, events, alerts, dispatcher: testDispatcher, log: testLog };

beforeAll(async () => {
  server = await startTestServer();
  orgId = (await createOrganization()).id;
});

beforeEach(() => {
  published = [];
  queued = [];
});

afterAll(async () => {
  await server.close();
});

/** Oldest first. */
const checksFor = (monitorId: string) =>
  testDb
    .select()
    .from(checks)
    .where(eq(checks.monitorId, monitorId))
    .orderBy(asc(checks.checkedAt), asc(checks.id));

const incidentsFor = (monitorId: string) =>
  testDb.select().from(incidents).where(eq(incidents.monitorId, monitorId));

const storedMonitor = async (monitorId: string) =>
  (await testDb.select().from(monitors).where(eq(monitors.id, monitorId)))[0]!;

/** Points the monitor at a path of the test server, i.e. makes the "site" up or down. */
const pointAt = (monitorId: string, path: string) =>
  testDb
    .update(monitors)
    .set({ url: `${server.url}${path}` })
    .where(eq(monitors.id, monitorId));

describe('processCheck: storing checks', () => {
  it('stores a successful check and updates last_checked_at', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/200` });

    const outcome = await processCheck(deps, { monitorId: monitor.id });

    expect(outcome).toMatchObject({ status: 'checked', result: { ok: true, statusCode: 200 } });
    const [check] = await checksFor(monitor.id);
    expect(check).toMatchObject({ ok: true, statusCode: 200, error: null });
    expect(check!.responseTimeMs).toBeGreaterThanOrEqual(0);
    expect((await storedMonitor(monitor.id)).lastCheckedAt).toEqual(check!.checkedAt);
  });

  it('stores a failed check with its error', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/503` });

    await processCheck(deps, { monitorId: monitor.id });

    const [check] = await checksFor(monitor.id);
    expect(check).toMatchObject({
      ok: false,
      statusCode: 503,
      error: 'Unexpected status 503 (expected 2xx or 3xx)',
    });
  });

  it("uses the monitor's current settings (method, timeout, expected status)", async () => {
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/slow/3000`,
      method: 'HEAD',
      intervalSeconds: 30,
      timeoutMs: 1000,
    });

    await processCheck(deps, { monitorId: monitor.id });

    const [check] = await checksFor(monitor.id);
    expect(check).toMatchObject({ ok: false, statusCode: null, error: 'Timed out after 1000 ms' });
    expect(server.requests.at(-1)).toMatchObject({ method: 'HEAD', path: '/slow/3000' });
  });

  it('rejects malformed job data', async () => {
    await expect(processCheck(deps, { monitorId: 'not-a-uuid' })).rejects.toThrow();
  });
});

describe('processCheck: skipping', () => {
  it('skips a paused monitor without making a request', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/200`, isPaused: true });
    const requestsBefore = server.requests.length;

    const outcome = await processCheck(deps, { monitorId: monitor.id });

    expect(outcome).toEqual({ status: 'skipped', monitorId: monitor.id, reason: 'paused' });
    expect(await checksFor(monitor.id)).toHaveLength(0);
    expect(server.requests).toHaveLength(requestsBefore);
    expect(published).toEqual([]);
  });

  it('skips a monitor that was deleted after its job was queued', async () => {
    const monitorId = '33333333-3333-4333-8333-333333333333';

    const outcome = await processCheck(deps, { monitorId });

    expect(outcome).toEqual({ status: 'skipped', monitorId, reason: 'not_found' });
  });

  /** Starts a slow check and runs `change` once the request has reached the server. */
  async function changeMidCheck(path: string, change: (monitorId: string) => Promise<unknown>) {
    const monitor = await createMonitor({ orgId, url: `${server.url}${path}` });
    const processing = processCheck(deps, { monitorId: monitor.id });
    // The request arriving means the monitor was already loaded for this check.
    await vi.waitFor(() => {
      expect(server.requests.some((r) => r.path === path)).toBe(true);
    });
    await change(monitor.id);
    return { monitor, outcome: await processing };
  }

  it('skips a monitor deleted while its request was in flight', async () => {
    const { monitor, outcome } = await changeMidCheck('/slow/301', (id) =>
      testDb.delete(monitors).where(eq(monitors.id, id)),
    );

    expect(outcome).toEqual({ status: 'skipped', monitorId: monitor.id, reason: 'not_found' });
  });

  it('skips a monitor paused while its request was in flight', async () => {
    const { monitor, outcome } = await changeMidCheck('/slow/302', (id) =>
      testDb.update(monitors).set({ isPaused: true }).where(eq(monitors.id, id)),
    );

    expect(outcome).toEqual({ status: 'skipped', monitorId: monitor.id, reason: 'paused' });
    expect(await checksFor(monitor.id)).toHaveLength(0);
    expect(published).toEqual([]);
  });
});

describe('processCheck: incidents', () => {
  it('drives a monitor up → down → up and records exactly one incident', async () => {
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/status/200`,
      failureThreshold: 2,
    });
    const check = () => processCheck(deps, { monitorId: monitor.id });

    await check();
    expect(await storedMonitor(monitor.id)).toMatchObject({ status: 'up' });

    await pointAt(monitor.id, '/status/500');
    await check(); // 1st failure: below the threshold
    expect(await storedMonitor(monitor.id)).toMatchObject({ status: 'up', consecutiveFailures: 1 });
    expect(await incidentsFor(monitor.id)).toHaveLength(0);

    const opened = await check(); // 2nd failure: down, incident opens
    await check(); // still down: no second incident
    expect(await storedMonitor(monitor.id)).toMatchObject({
      status: 'down',
      consecutiveFailures: 3,
    });

    await pointAt(monitor.id, '/status/200');
    const resolved = await check(); // recovers
    expect(await storedMonitor(monitor.id)).toMatchObject({ status: 'up', consecutiveFailures: 0 });

    const stored = await incidentsFor(monitor.id);
    expect(stored).toHaveLength(1);
    const [incident] = stored;
    const failingChecks = (await checksFor(monitor.id)).filter((c) => !c.ok);
    expect(incident).toMatchObject({
      cause: 'Unexpected status 500 (expected 2xx or 3xx)',
      // The incident starts at the first failure of the streak, not at the 2nd failure that
      // crossed the threshold.
      startedAt: failingChecks[0]!.checkedAt,
    });
    expect(incident!.resolvedAt).not.toBeNull();

    expect(opened).toMatchObject({
      incidentChanges: [{ type: 'opened', incident: { id: incident!.id } }],
    });
    expect(resolved).toMatchObject({
      incidentChanges: [{ type: 'resolved', incident: { id: incident!.id } }],
    });
  });

  it('starts the incident at the first failure of the streak (threshold 3)', async () => {
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/status/500`,
      failureThreshold: 3,
    });
    const check = () => processCheck(deps, { monitorId: monitor.id });

    await check();
    await check();
    expect(await incidentsFor(monitor.id)).toHaveLength(0);
    await check(); // 3rd failure: the incident opens

    const [first, second, third] = await checksFor(monitor.id);
    const [incident] = await incidentsFor(monitor.id);
    expect(first!.checkedAt.getTime()).toBeLessThan(third!.checkedAt.getTime());
    expect(incident!.startedAt).toEqual(first!.checkedAt);
    expect(incident!.startedAt).not.toEqual(second!.checkedAt);
  });

  it('ignores failures before a success: a flapping site never opens an incident', async () => {
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/status/500`,
      failureThreshold: 3,
    });
    const check = () => processCheck(deps, { monitorId: monitor.id });

    // fail, fail, ok, fail, fail, ok: never 3 in a row.
    for (const path of ['/status/500', '/status/500', '/status/200']) {
      await pointAt(monitor.id, path);
      await check();
    }
    for (const path of ['/status/500', '/status/500', '/status/200']) {
      await pointAt(monitor.id, path);
      await check();
    }

    expect(await incidentsFor(monitor.id)).toHaveLength(0);
    expect(await storedMonitor(monitor.id)).toMatchObject({ status: 'up', consecutiveFailures: 0 });
  });

  it('counts only the current streak when an earlier one was broken by a success', async () => {
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/status/500`,
      failureThreshold: 2,
    });
    const check = () => processCheck(deps, { monitorId: monitor.id });

    await check(); // failure (old streak)
    await pointAt(monitor.id, '/status/200');
    await check(); // success breaks it
    await pointAt(monitor.id, '/status/500');
    await check(); // new streak, 1st failure
    await check(); // 2nd: opens

    const all = await checksFor(monitor.id);
    const [incident] = await incidentsFor(monitor.id);
    expect(incident!.startedAt).toEqual(all[2]!.checkedAt);
  });

  it('opens only one incident when two checks of the same monitor race', async () => {
    // Threshold 1: each of the two failing checks would open an incident on its own.
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/status/500`,
      failureThreshold: 1,
      status: 'up',
    });

    // Force a real overlap: the test holds the monitor's row lock, both checks run their
    // request and then queue up behind the lock, and only then is it released. With
    // FOR UPDATE the second check waits for the first to commit and reads status `down`.
    // Without it, both would read `up` and both try to open an incident.
    const blocker = await testPool.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM monitors WHERE id = $1 FOR UPDATE', [monitor.id]);

    const racing = Promise.allSettled([
      processCheck(deps, { monitorId: monitor.id }),
      processCheck(deps, { monitorId: monitor.id }),
    ]);
    await vi.waitFor(async () => expect(await sessionsWaitingForLock()).toBe(2), {
      timeout: 5000,
    });
    await blocker.query('COMMIT');
    blocker.release();
    const outcomes = await racing;

    expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await incidentsFor(monitor.id)).toHaveLength(1);
    expect(await checksFor(monitor.id)).toHaveLength(2);
    expect(await storedMonitor(monitor.id)).toMatchObject({
      status: 'down',
      consecutiveFailures: 2,
    });
  });
});

/** Database sessions currently blocked waiting for a lock. */
async function sessionsWaitingForLock(): Promise<number> {
  const { rows } = await testPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_stat_activity
     WHERE wait_event_type = 'Lock' AND datname = current_database()`,
  );
  return rows[0]!.n;
}

describe('processCheck: alert deliveries', () => {
  it('creates and queues one delivery per enabled channel when an incident opens and resolves', async () => {
    const org = await createOrganization();
    const webhook = await createAlertChannel({ orgId: org.id });
    const email = await createAlertChannel({
      orgId: org.id,
      type: 'email',
      config: { to: 'ops@example.com' },
    });
    await createAlertChannel({ orgId: org.id, name: 'Muted', enabled: false });
    const monitor = await createMonitor({
      orgId: org.id,
      url: `${server.url}/status/500`,
      failureThreshold: 1,
    });

    await processCheck(deps, { monitorId: monitor.id }); // opens
    await processCheck(deps, { monitorId: monitor.id }); // still down: no new alerts
    await pointAt(monitor.id, '/status/200');
    await processCheck(deps, { monitorId: monitor.id }); // resolves

    const [incident] = await incidentsFor(monitor.id);
    const rows = await testDb
      .select()
      .from(alertDeliveries)
      .where(eq(alertDeliveries.incidentId, incident!.id));
    const summary = rows.map((r) => `${r.event}:${r.channelId}`).sort();
    expect(summary).toEqual(
      [
        `opened:${webhook.id}`,
        `opened:${email.id}`,
        `resolved:${webhook.id}`,
        `resolved:${email.id}`,
      ].sort(),
    );
    expect(rows.every((r) => r.status === 'pending' && r.attempts === 0)).toBe(true);
    // Every created delivery was queued, with its idempotency key as the job id.
    expect(queued.map((d) => d.id).sort()).toEqual(rows.map((r) => r.id).sort());
    expect(queued.map((d) => d.idempotencyKey)).toContain(`${incident!.id}_opened_${webhook.id}`);
  });

  it('queues nothing for an org without enabled channels', async () => {
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/status/500`,
      failureThreshold: 1,
    });

    await processCheck(deps, { monitorId: monitor.id });

    expect(await incidentsFor(monitor.id)).toHaveLength(1);
    expect(queued).toEqual([]);
  });
});

describe('processCheck: live events', () => {
  it('publishes a check event with the new status to the monitor’s org', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/200` });

    await processCheck(deps, { monitorId: monitor.id });

    expect(published).toEqual([
      {
        orgId,
        event: {
          type: 'check',
          monitorId: monitor.id,
          status: 'up',
          check: expect.objectContaining({ ok: true, statusCode: 200 }) as unknown,
        },
      },
    ]);
  });

  it('publishes incident events after the check event', async () => {
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/status/500`,
      failureThreshold: 1,
    });

    await processCheck(deps, { monitorId: monitor.id });
    await pointAt(monitor.id, '/status/200');
    await processCheck(deps, { monitorId: monitor.id });

    expect(published.map(({ event }) => event.type)).toEqual([
      'check',
      'incident.opened',
      'check',
      'incident.resolved',
    ]);
    const [incident] = await incidentsFor(monitor.id);
    expect(published[1]!.event).toMatchObject({ incident: { id: incident!.id } });
  });
});
