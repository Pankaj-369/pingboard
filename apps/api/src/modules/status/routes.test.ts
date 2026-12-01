// The public status page: what it shows, what it never shows, slug probing, the Redis
// cache and the per-IP rate limit.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { testDb, testRedis } from '../../../test/db.js';
import {
  createIncident,
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../../test/factories.js';
import { checks, monitors } from '../../db/schema.js';
import { eq } from 'drizzle-orm';
import { statusCacheKey } from './cache.js';
import type { PublicStatusPage } from './service.js';

const app = buildTestApp();

const DAY = 24 * 60 * 60 * 1000;
const now = new Date();
/** Noon UTC, `daysAgo` days before today (UTC). Always inside that UTC day. */
const noonUtc = (daysAgo: number) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12) - daysAgo * DAY);
const dateOf = (daysAgo: number) => noonUtc(daysAgo).toISOString().slice(0, 10);

let slug: string;
let orgId: string;
let ownerAuth: { Authorization: string };
let apiMonitorId: string;
let emptySlug: string;

/** The page as JSON (dates are strings on the wire). */
type PageJson = Omit<PublicStatusPage, 'incidents' | 'generatedAt'> & {
  incidents: { monitorName: string; startedAt: string; resolvedAt: string | null }[];
};

const fetchPage = (pageSlug: string) => request(app).get(`/api/public/status/${pageSlug}`);

beforeAll(async () => {
  slug = `acme-${Date.now()}`;
  const org = await createOrganization({ name: 'Acme', slug });
  orgId = org.id;
  const owner = await createUser({ email: `owner-${Date.now()}@acme.test` });
  await createMembership({ userId: owner.id, orgId, role: 'owner' });
  ownerAuth = await authHeader(owner.id);

  const website = await createMonitor({
    orgId,
    name: 'Website',
    url: 'https://secret-origin.acme.test/health',
    isPublic: true,
    status: 'up',
  });
  const api = await createMonitor({ orgId, name: 'API', isPublic: true, status: 'down' });
  apiMonitorId = api.id;
  const internal = await createMonitor({ orgId, name: 'Internal admin', status: 'down' });

  await testDb.insert(checks).values([
    // Today: 3 of 4 succeed.
    ...[true, true, true, false].map((ok, i) => ({
      monitorId: website.id,
      checkedAt: new Date(noonUtc(0).getTime() + i * 60_000),
      ok,
    })),
    // Yesterday: 2 of 2. Two days ago: no checks at all (e.g. paused).
    { monitorId: website.id, checkedAt: noonUtc(1), ok: true },
    { monitorId: website.id, checkedAt: noonUtc(1), ok: true },
    // The first day of the 90 shown, and one day too old.
    { monitorId: website.id, checkedAt: noonUtc(89), ok: false },
    { monitorId: website.id, checkedAt: noonUtc(90), ok: false },
    { monitorId: internal.id, checkedAt: noonUtc(0), ok: false },
  ]);

  await createIncident({ monitorId: api.id, startedAt: noonUtc(0), resolvedAt: null });
  await createIncident({
    monitorId: website.id,
    startedAt: noonUtc(10),
    resolvedAt: new Date(noonUtc(10).getTime() + 60_000),
    cause: 'TLS error: Hostname secret-origin.acme.test does not match',
  });
  // Resolved too long ago, and one on a private monitor: both hidden.
  await createIncident({
    monitorId: website.id,
    startedAt: noonUtc(120),
    resolvedAt: noonUtc(119),
  });
  await createIncident({ monitorId: internal.id, startedAt: noonUtc(0), resolvedAt: null });

  emptySlug = `quiet-${Date.now()}`;
  const quiet = await createOrganization({ slug: emptySlug });
  await createMonitor({ orgId: quiet.id, name: 'Private only', isPublic: false });
});

describe('GET /api/public/status/:slug', () => {
  it('shows the public monitors with their status and 90 daily uptime values', async () => {
    const res = await fetchPage(slug);

    expect(res.status).toBe(200);
    const page = res.body as PageJson;
    expect(page.organization).toEqual({ name: 'Acme' });
    expect(page.monitors.map((m) => [m.name, m.status])).toEqual([
      ['Website', 'up'],
      ['API', 'down'],
    ]);

    const website = page.monitors[0]!;
    expect(website.days).toHaveLength(90);
    expect(website.days[0]!.date).toBe(dateOf(89));
    expect(website.days.at(-1)!.date).toBe(dateOf(0));
    const byDate = new Map(website.days.map((d) => [d.date, d.uptime]));
    expect(byDate.get(dateOf(0))).toBe(75);
    expect(byDate.get(dateOf(1))).toBe(100);
    expect(byDate.get(dateOf(89))).toBe(0);
    // No checks that day: no data, not 100%.
    expect(byDate.get(dateOf(2))).toBeNull();
    // 5 of 7 checks in the window; the 90-days-ago failure is outside it.
    expect(website.uptime).toBe(71.43);
    // The API monitor has no checks at all.
    expect(page.monitors[1]!.uptime).toBeNull();
    expect(page.monitors[1]!.days.every((d) => d.uptime === null)).toBe(true);
  });

  it('summarises the overall status', async () => {
    const page = (await fetchPage(slug)).body as PageJson;

    expect(page.overall).toBe('partial_outage');
  });

  it('lists open incidents and those resolved in the last 90 days, public monitors only', async () => {
    const page = (await fetchPage(slug)).body as PageJson;

    expect(page.incidents.map((i) => [i.monitorName, i.resolvedAt === null])).toEqual([
      ['API', true],
      ['Website', false],
    ]);
  });

  it('never exposes URLs, ids, emails, causes or channel details', async () => {
    const res = await fetchPage(slug);
    const text = JSON.stringify(res.body);

    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(text).not.toContain('secret-origin');
    expect(text).not.toContain('@');
    expect(text).not.toContain('Internal admin');
    expect(text).not.toMatch(/"(url|id|orgId|cause|email|config|channel\w*)":/);
  });

  it('gives the same 404 for an unknown slug and an org without public monitors', async () => {
    const unknown = await fetchPage(`no-such-org-${Date.now()}`);
    const empty = await fetchPage(emptySlug);
    const malformed = await fetchPage('Not_A_Slug');

    expect(unknown.status).toBe(404);
    expect(empty.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(empty.body).toEqual(unknown.body);
    expect(malformed.body).toEqual(unknown.body);
  });
});

describe('caching', () => {
  it('serves repeat requests from Redis for 30 s, even if the data changed meanwhile', async () => {
    await testRedis.del(statusCacheKey(slug));

    const first = await fetchPage(slug);
    await testDb.update(monitors).set({ status: 'up' }).where(eq(monitors.id, apiMonitorId));
    const second = await fetchPage(slug);

    expect(first.headers['x-cache']).toBe('MISS');
    expect(second.headers['x-cache']).toBe('HIT');
    // Still the cached answer: up to 30 s stale by design.
    expect((second.body as PageJson).overall).toBe('partial_outage');
    const ttl = await testRedis.ttl(statusCacheKey(slug));
    expect(ttl).toBeGreaterThan(25);
    expect(ttl).toBeLessThanOrEqual(30);
  });

  it('rebuilds the page from the database once the cache entry expires', async () => {
    await testRedis.pexpire(statusCacheKey(slug), 1);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const res = await fetchPage(slug);

    expect(res.headers['x-cache']).toBe('MISS');
    expect((res.body as PageJson).overall).toBe('operational');
  });

  it('caches a 404 too, for 10 s', async () => {
    const missing = `missing-${Date.now()}`;

    const first = await fetchPage(missing);
    const second = await fetchPage(missing);

    expect([first.status, second.status]).toEqual([404, 404]);
    expect(second.headers['x-cache']).toBe('HIT');
    const ttl = await testRedis.ttl(statusCacheKey(missing));
    expect(ttl).toBeGreaterThan(5);
    expect(ttl).toBeLessThanOrEqual(10);
  });

  it('drops the cached page when the org changes its slug, so the old address stops at once', async () => {
    await fetchPage(slug); // cached
    const newSlug = `acme-renamed-${Date.now()}`;
    await fetchPage(newSlug); // a cached 404 for the new address

    const res = await request(app)
      .patch(`/api/orgs/${orgId}`)
      .set(ownerAuth)
      .send({ slug: newSlug });

    expect(res.status).toBe(200);
    expect((await fetchPage(slug)).status).toBe(404);
    expect((await fetchPage(newSlug)).status).toBe(200);
    slug = newSlug;
  });
});

describe('cache invalidation on monitor changes', () => {
  const cached = async () => (await testRedis.exists(statusCacheKey(slug))) === 1;
  const patchMonitor = (id: string, body: object) =>
    request(app).patch(`/api/orgs/${orgId}/monitors/${id}`).set(ownerAuth).send(body).expect(200);
  const names = (res: request.Response) => (res.body as PageJson).monitors.map((m) => m.name);

  it('drops the page when a public monitor is renamed', async () => {
    await fetchPage(slug);

    await patchMonitor(apiMonitorId, { name: 'Public API' });

    expect(await cached()).toBe(false);
    expect(names(await fetchPage(slug))).toContain('Public API');
  });

  it('drops the page when a monitor is made public, and when it is made private', async () => {
    const hidden = await createMonitor({ orgId, name: 'Billing' });
    await fetchPage(slug);

    await patchMonitor(hidden.id, { isPublic: true });
    expect(names(await fetchPage(slug))).toContain('Billing');

    await patchMonitor(hidden.id, { isPublic: false });
    expect(names(await fetchPage(slug))).not.toContain('Billing');
  });

  it('drops the page when a public monitor is deleted', async () => {
    const doomed = await createMonitor({ orgId, name: 'Legacy', isPublic: true });
    await testRedis.del(statusCacheKey(slug));
    expect(names(await fetchPage(slug))).toContain('Legacy');

    await request(app)
      .delete(`/api/orgs/${orgId}/monitors/${doomed.id}`)
      .set(ownerAuth)
      .expect(204);

    expect(names(await fetchPage(slug))).not.toContain('Legacy');
  });

  it('keeps the page for changes visitors cannot see', async () => {
    const internal = await createMonitor({ orgId, name: 'Private thing' });
    await fetchPage(slug);

    await patchMonitor(internal.id, { name: 'Still private' });
    await patchMonitor(apiMonitorId, { failureThreshold: 5 });

    expect(await cached()).toBe(true);
  });
});

describe('rate limit', () => {
  it('limits requests per IP, cached answers included', async () => {
    const limited = buildTestApp({ publicRateLimit: { limit: 2, windowMs: 60_000 } });
    // Start from a fresh counter: the other tests in this file used the same one.
    const keys = await testRedis.keys('rl:public-status:*');
    if (keys.length > 0) await testRedis.del(...keys);

    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await request(limited).get(`/api/public/status/${slug}`)).status);
    }

    expect(statuses).toEqual([200, 200, 429]);
  });
});
