// Monitors API within one organisation: CRUD, pause/resume, validation, roles and the
// SSRF guard. Isolation between organisations lives in tenant-isolation.test.ts.
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { testChecksQueue, testDb, testRedis } from '../../../test/db.js';
import {
  createIncident,
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../../test/factories.js';
import type { ErrorBody } from '../../../test/types.js';
import { checks, incidents } from '../../db/schema.js';
import { orgChannel } from '../../lib/org-events.js';
import type { MembershipRole } from '../../middleware/rbac.js';
import type { Monitor, MonitorWithStats } from './service.js';

const app = buildTestApp();

let orgId: string;
let base: string;
const headers = {} as Record<MembershipRole, { Authorization: string }>;

beforeAll(async () => {
  const org = await createOrganization();
  orgId = org.id;
  base = `/api/orgs/${orgId}/monitors`;
  for (const role of ['owner', 'admin', 'member'] as const) {
    const user = await createUser();
    await createMembership({ userId: user.id, orgId, role });
    headers[role] = await authHeader(user.id);
  }
});

const errorCode = (body: unknown) => (body as ErrorBody).error.code;
const monitorOf = (body: unknown) => (body as { monitor: Monitor }).monitor;

describe('POST /monitors', () => {
  it('creates a monitor with defaults in the caller’s org', async () => {
    const res = await request(app)
      .post(base)
      .set(headers.admin)
      .send({ name: 'Homepage', url: 'https://example.com' });

    expect(res.status).toBe(201);
    expect(monitorOf(res.body)).toMatchObject({
      orgId,
      name: 'Homepage',
      url: 'https://example.com',
      method: 'GET',
      intervalSeconds: 60,
      timeoutMs: 10_000,
      expectedStatus: null,
      failureThreshold: 3,
      isPaused: false,
      isPublic: false,
      status: 'pending',
    });
  });

  it('ignores status and consecutiveFailures sent by the client', async () => {
    const res = await request(app)
      .post(base)
      .set(headers.owner)
      .send({ name: 'Sneaky', url: 'https://example.com', status: 'up', consecutiveFailures: 99 });

    expect(res.status).toBe(201);
    expect(monitorOf(res.body)).toMatchObject({ status: 'pending', consecutiveFailures: 0 });
  });

  it('is forbidden for a member', async () => {
    const res = await request(app)
      .post(base)
      .set(headers.member)
      .send({ name: 'Nope', url: 'https://example.com' });

    expect(res.status).toBe(403);
    expect(errorCode(res.body)).toBe('FORBIDDEN');
  });

  it('requires authentication', async () => {
    const res = await request(app).post(base).send({ name: 'x', url: 'https://example.com' });

    expect(res.status).toBe(401);
  });

  it.each([
    [{ name: 'x', url: 'ftp://example.com' }, 'url'],
    [{ name: 'x', url: 'not a url' }, 'url'],
    [{ name: '', url: 'https://example.com' }, 'name'],
    [{ name: 'x', url: 'https://example.com', intervalSeconds: 10 }, 'intervalSeconds'],
    [{ name: 'x', url: 'https://example.com', intervalSeconds: 4000 }, 'intervalSeconds'],
    [{ name: 'x', url: 'https://example.com', timeoutMs: 500 }, 'timeoutMs'],
    [
      { name: 'x', url: 'https://example.com', intervalSeconds: 30, timeoutMs: 30_000 },
      'timeoutMs',
    ],
  ])('rejects %j with a validation error on %s', async (body, field) => {
    const res = await request(app).post(base).set(headers.owner).send(body);

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('VALIDATION_ERROR');
    expect((res.body as ErrorBody).error.issues?.map((issue) => issue.path[0])).toContain(field);
  });

  it.each([
    'http://localhost:6379',
    'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://db.internal/',
    'http://[::1]/',
  ])('refuses the private target %s (SSRF guard)', async (url) => {
    const res = await request(app).post(base).set(headers.owner).send({ name: 'x', url });

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('UNSAFE_URL');
  });

  it('refuses a host that does not resolve', async () => {
    const res = await request(app)
      .post(base)
      .set(headers.owner)
      .send({ name: 'x', url: 'https://nowhere.invalid' });

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('UNSAFE_URL');
  });
});

describe('GET /monitors and /monitors/:id', () => {
  it('lets a member list and read monitors', async () => {
    const monitor = await createMonitor({ orgId, name: 'Readable' });

    const list = await request(app).get(base).set(headers.member);
    const one = await request(app).get(`${base}/${monitor.id}`).set(headers.member);

    expect(list.status).toBe(200);
    expect((list.body as { monitors: Monitor[] }).monitors.map((m) => m.id)).toContain(monitor.id);
    expect(one.status).toBe(200);
    expect(monitorOf(one.body)).toMatchObject({ id: monitor.id, name: 'Readable' });
  });

  it('includes uptime and average response time over the last 24 hours', async () => {
    const monitor = await createMonitor({ orgId, name: 'With checks' });
    const quiet = await createMonitor({ orgId, name: 'No checks yet' });
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
    await testDb.insert(checks).values([
      { monitorId: monitor.id, checkedAt: hoursAgo(1), ok: true, responseTimeMs: 100 },
      { monitorId: monitor.id, checkedAt: hoursAgo(2), ok: true, responseTimeMs: 200 },
      { monitorId: monitor.id, checkedAt: hoursAgo(3), ok: true, responseTimeMs: 301 },
      // A timeout: counts against uptime, but has no response time to average.
      { monitorId: monitor.id, checkedAt: hoursAgo(4), ok: false, responseTimeMs: null },
      // Older than 24 hours: ignored.
      { monitorId: monitor.id, checkedAt: hoursAgo(25), ok: false, responseTimeMs: 9000 },
    ]);

    const res = await request(app).get(base).set(headers.member);

    const listed = (res.body as { monitors: MonitorWithStats[] }).monitors;
    expect(listed.find((m) => m.id === monitor.id)).toMatchObject({
      uptime24h: 75,
      avgResponseMs24h: 200,
    });
    expect(listed.find((m) => m.id === quiet.id)).toMatchObject({
      uptime24h: null,
      avgResponseMs24h: null,
    });
  });

  it('returns 404 for an unknown or malformed monitor id', async () => {
    const unknown = await request(app)
      .get(`${base}/00000000-0000-4000-8000-000000000000`)
      .set(headers.owner);
    const malformed = await request(app).get(`${base}/not-a-uuid`).set(headers.owner);

    expect(unknown.status).toBe(404);
    expect(malformed.status).toBe(404);
  });
});

describe('PATCH /monitors/:id', () => {
  it('updates only the fields sent', async () => {
    const monitor = await createMonitor({ orgId, name: 'Before', intervalSeconds: 120 });

    const res = await request(app)
      .patch(`${base}/${monitor.id}`)
      .set(headers.admin)
      .send({ name: 'After', isPublic: true });

    expect(res.status).toBe(200);
    expect(monitorOf(res.body)).toMatchObject({
      name: 'After',
      isPublic: true,
      intervalSeconds: 120,
    });
  });

  it('checks timeout < interval against the stored value of the other field', async () => {
    const monitor = await createMonitor({ orgId, intervalSeconds: 60, timeoutMs: 30_000 });

    const res = await request(app)
      .patch(`${base}/${monitor.id}`)
      .set(headers.owner)
      .send({ intervalSeconds: 30 });

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('VALIDATION_ERROR');
  });

  it('applies the SSRF guard to a changed URL', async () => {
    const monitor = await createMonitor({ orgId });

    const res = await request(app)
      .patch(`${base}/${monitor.id}`)
      .set(headers.owner)
      .send({ url: 'http://127.0.0.1:5432' });

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('UNSAFE_URL');
  });

  it('rejects an empty body', async () => {
    const monitor = await createMonitor({ orgId });

    const res = await request(app).patch(`${base}/${monitor.id}`).set(headers.owner).send({});

    expect(res.status).toBe(400);
  });

  it('is forbidden for a member', async () => {
    const monitor = await createMonitor({ orgId });

    const res = await request(app)
      .patch(`${base}/${monitor.id}`)
      .set(headers.member)
      .send({ name: 'x' });

    expect(res.status).toBe(403);
  });
});

describe('DELETE /monitors/:id', () => {
  it('deletes the monitor', async () => {
    const monitor = await createMonitor({ orgId });

    const res = await request(app).delete(`${base}/${monitor.id}`).set(headers.admin);
    const after = await request(app).get(`${base}/${monitor.id}`).set(headers.admin);

    expect(res.status).toBe(204);
    expect(after.status).toBe(404);
  });

  it('is forbidden for a member', async () => {
    const monitor = await createMonitor({ orgId });

    const res = await request(app).delete(`${base}/${monitor.id}`).set(headers.member);

    expect(res.status).toBe(403);
  });
});

describe('pause and resume', () => {
  it('pausing sets status paused; resuming goes back to pending with a clean count', async () => {
    const monitor = await createMonitor({ orgId, status: 'down', consecutiveFailures: 5 });

    const paused = await request(app).post(`${base}/${monitor.id}/pause`).set(headers.admin);
    expect(paused.status).toBe(200);
    expect(monitorOf(paused.body)).toMatchObject({ isPaused: true, status: 'paused' });

    const resumed = await request(app).post(`${base}/${monitor.id}/resume`).set(headers.admin);
    expect(resumed.status).toBe(200);
    expect(monitorOf(resumed.body)).toMatchObject({
      isPaused: false,
      status: 'pending',
      consecutiveFailures: 0,
    });
  });

  it('pausing a down monitor closes its open incident, so resuming starts clean', async () => {
    const monitor = await createMonitor({ orgId, status: 'down', consecutiveFailures: 3 });
    const old = await createIncident({
      monitorId: monitor.id,
      resolvedAt: new Date(Date.now() - 60_000),
      startedAt: new Date(Date.now() - 120_000),
    });
    const open = await createIncident({ monitorId: monitor.id });

    await request(app).post(`${base}/${monitor.id}/pause`).set(headers.owner).expect(200);

    const [stillOld] = await testDb.select().from(incidents).where(eq(incidents.id, old.id));
    const [closed] = await testDb.select().from(incidents).where(eq(incidents.id, open.id));
    expect(closed!.resolvedAt).not.toBeNull();
    expect(stillOld!.resolvedAt).toEqual(old.resolvedAt);
  });

  it('resuming a monitor that is not paused leaves its status alone', async () => {
    const monitor = await createMonitor({ orgId, status: 'up' });

    const res = await request(app).post(`${base}/${monitor.id}/resume`).set(headers.owner);

    expect(res.status).toBe(200);
    expect(monitorOf(res.body)).toMatchObject({ isPaused: false, status: 'up' });
  });

  it.each(['pause', 'resume'])('%s is forbidden for a member', async (action) => {
    const monitor = await createMonitor({ orgId });

    const res = await request(app).post(`${base}/${monitor.id}/${action}`).set(headers.member);

    expect(res.status).toBe(403);
  });
});

describe('job schedulers (one per active monitor, in Redis)', () => {
  const stored = (monitorId: string) => testChecksQueue.getJobScheduler(monitorId);

  it('are created with the monitor and follow its interval', async () => {
    const created = await request(app)
      .post(base)
      .set(headers.owner)
      .send({ name: 'Scheduled', url: 'https://example.com', intervalSeconds: 120 });
    const { id } = monitorOf(created.body);
    expect(await stored(id)).toMatchObject({ key: id, every: 120_000 });

    await request(app).patch(`${base}/${id}`).set(headers.owner).send({ intervalSeconds: 300 });
    expect((await stored(id))?.every).toBe(300_000);
  });

  it('are removed on pause, restored on resume and removed on delete', async () => {
    const created = await request(app)
      .post(base)
      .set(headers.owner)
      .send({ name: 'Lifecycle', url: 'https://example.com' });
    const { id } = monitorOf(created.body);

    await request(app).post(`${base}/${id}/pause`).set(headers.owner);
    expect(await stored(id)).toBeUndefined();

    await request(app).post(`${base}/${id}/resume`).set(headers.owner);
    expect((await stored(id))?.every).toBe(60_000);

    await request(app).delete(`${base}/${id}`).set(headers.owner);
    expect(await stored(id)).toBeUndefined();
  });

  it('are not touched by requests that fail validation or RBAC', async () => {
    const before = (await testChecksQueue.getJobSchedulers()).length;

    await request(app)
      .post(base)
      .set(headers.member)
      .send({ name: 'x', url: 'https://example.com' });
    await request(app).post(base).set(headers.owner).send({ name: 'x', url: 'http://127.0.0.1' });

    expect(await testChecksQueue.getJobSchedulers()).toHaveLength(before);
  });
});

describe('live events', () => {
  // Listens on the org's channel like the SSE route does (subscribe mode needs its own connection).
  const subscriber = testRedis.duplicate();
  const received: { type: string; monitorId: string; monitor?: Monitor }[] = [];

  beforeAll(async () => {
    subscriber.on('message', (_channel: string, message: string) => {
      received.push(JSON.parse(message) as (typeof received)[number]);
    });
    await subscriber.subscribe(orgChannel(orgId));
  });

  afterAll(async () => {
    await subscriber.quit();
  });

  it('publishes monitor.paused with the updated monitor', async () => {
    const monitor = await createMonitor({ orgId, name: 'Announced pause' });

    await request(app).post(`${base}/${monitor.id}/pause`).set(headers.admin).expect(200);

    await vi.waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          type: 'monitor.paused',
          monitorId: monitor.id,
          monitor: expect.objectContaining({ isPaused: true, status: 'paused' }) as unknown,
        }),
      ),
    );
  });

  it('publishes monitor.deleted', async () => {
    const monitor = await createMonitor({ orgId, name: 'Announced delete' });

    await request(app).delete(`${base}/${monitor.id}`).set(headers.admin).expect(204);

    await vi.waitFor(() =>
      expect(received).toContainEqual({ type: 'monitor.deleted', monitorId: monitor.id }),
    );
  });
});
