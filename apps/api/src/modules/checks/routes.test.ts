// Monitor stats (uptime windows, the bucketed response-time series) and recent checks.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { testDb } from '../../../test/db.js';
import {
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../../test/factories.js';
import type { ErrorBody } from '../../../test/types.js';
import { checks } from '../../db/schema.js';

const app = buildTestApp();

const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms);

let orgId: string;
let monitorId: string;
let quietMonitorId: string;
let otherOrgMonitorId: string;
let headers: { Authorization: string };

/** The JSON shape of a series point (dates arrive as strings). */
interface Point {
  bucket: string;
  avgResponseMs: number | null;
  checks: number;
  failures: number;
}
interface StatsBody {
  uptime: Record<'24h' | '7d' | '30d', number | null>;
  avgResponseMs: Record<'24h' | '7d' | '30d', number | null>;
  series: { range: string; bucket: string; points: Point[] };
}

beforeAll(async () => {
  orgId = (await createOrganization()).id;
  const user = await createUser();
  await createMembership({ userId: user.id, orgId, role: 'member' });
  headers = await authHeader(user.id);

  monitorId = (await createMonitor({ orgId })).id;
  quietMonitorId = (await createMonitor({ orgId, name: 'No checks' })).id;
  otherOrgMonitorId = (await createMonitor({ orgId: (await createOrganization()).id })).id;

  await testDb.insert(checks).values([
    { monitorId, checkedAt: ago(1 * HOUR), ok: true, statusCode: 200, responseTimeMs: 100 },
    // A timeout: counts against uptime, has no response time.
    { monitorId, checkedAt: ago(2 * HOUR), ok: false, responseTimeMs: null, error: 'Timed out' },
    { monitorId, checkedAt: ago(3 * 24 * HOUR), ok: true, statusCode: 200, responseTimeMs: 300 },
    // A 500 got a response, so its time counts in the average.
    { monitorId, checkedAt: ago(10 * 24 * HOUR), ok: false, statusCode: 500, responseTimeMs: 500 },
    // Older than every window.
    { monitorId, checkedAt: ago(40 * 24 * HOUR), ok: false, statusCode: 500, responseTimeMs: 9999 },
  ]);
});

const statsUrl = (id: string, range?: string) =>
  `/api/orgs/${orgId}/monitors/${id}/stats${range ? `?range=${range}` : ''}`;

/** The point whose bucket contains `time`. */
function pointAt(points: Point[], time: Date, bucketMs: number): Point | undefined {
  return points.find((p) => {
    const start = Date.parse(p.bucket);
    return start <= time.getTime() && time.getTime() < start + bucketMs;
  });
}

describe('GET /monitors/:monitorId/stats', () => {
  it('returns uptime and average response time for 24 h, 7 d and 30 d', async () => {
    const res = await request(app).get(statsUrl(monitorId)).set(headers);

    expect(res.status).toBe(200);
    const body = res.body as StatsBody;
    expect(body.uptime).toEqual({ '24h': 50, '7d': 66.67, '30d': 50 });
    expect(body.avgResponseMs).toEqual({ '24h': 100, '7d': 200, '30d': 300 });
  });

  it('buckets the last 24 hours into 15-minute points, keeping empty buckets', async () => {
    const res = await request(app).get(statsUrl(monitorId)).set(headers);

    const { series } = res.body as StatsBody;
    expect(series).toMatchObject({ range: '24h', bucket: '15 minutes' });
    // Every bucket of the range, from the one 24 h ago to the current one.
    expect(series.points).toHaveLength(97);
    const steps = series.points.slice(1).map((p, i) => {
      return Date.parse(p.bucket) - Date.parse(series.points[i]!.bucket);
    });
    expect(new Set(steps)).toEqual(new Set([15 * 60 * 1000]));
    // Buckets are aligned to the clock: every boundary is a multiple of 15 minutes.
    expect(Date.parse(series.points[0]!.bucket) % (15 * 60 * 1000)).toBe(0);

    const quarter = 15 * 60 * 1000;
    expect(pointAt(series.points, ago(1 * HOUR), quarter)).toMatchObject({
      avgResponseMs: 100,
      checks: 1,
      failures: 0,
    });
    expect(pointAt(series.points, ago(2 * HOUR), quarter)).toMatchObject({
      avgResponseMs: null,
      checks: 1,
      failures: 1,
    });
    const totalChecks = series.points.reduce((sum, p) => sum + p.checks, 0);
    expect(totalChecks).toBe(2);
  });

  it('uses 2-hour buckets for 7 days', async () => {
    const res = await request(app).get(statsUrl(monitorId, '7d')).set(headers);

    const { series } = res.body as StatsBody;
    expect(series).toMatchObject({ range: '7d', bucket: '2 hours' });
    expect(series.points).toHaveLength(85);
    expect(pointAt(series.points, ago(3 * 24 * HOUR), 2 * HOUR)).toMatchObject({
      avgResponseMs: 300,
      checks: 1,
    });
  });

  it('returns nulls and empty buckets for a monitor without checks', async () => {
    const res = await request(app).get(statsUrl(quietMonitorId, '30d')).set(headers);

    const body = res.body as StatsBody;
    expect(body.uptime).toEqual({ '24h': null, '7d': null, '30d': null });
    expect(body.series.points).toHaveLength(121);
    expect(body.series.points.every((p) => p.checks === 0 && p.avgResponseMs === null)).toBe(true);
  });

  it('rejects an unknown range', async () => {
    const res = await request(app).get(statsUrl(monitorId, '1y')).set(headers);

    expect(res.status).toBe(400);
  });

  it("returns 404 for another organisation's monitor", async () => {
    const res = await request(app).get(statsUrl(otherOrgMonitorId)).set(headers);

    expect(res.status).toBe(404);
    expect((res.body as ErrorBody).error.code).toBe('NOT_FOUND');
  });
});

describe('GET /monitors/:monitorId/checks', () => {
  it('returns the most recent checks, newest first, up to the limit', async () => {
    const res = await request(app)
      .get(`/api/orgs/${orgId}/monitors/${monitorId}/checks?limit=2`)
      .set(headers);

    expect(res.status).toBe(200);
    const list = (res.body as { checks: { responseTimeMs: number | null; error: string }[] })
      .checks;
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ responseTimeMs: 100 });
    expect(list[1]).toMatchObject({ responseTimeMs: null, error: 'Timed out' });
  });

  it("returns 404 for another organisation's monitor", async () => {
    const res = await request(app)
      .get(`/api/orgs/${orgId}/monitors/${otherOrgMonitorId}/checks`)
      .set(headers);

    expect(res.status).toBe(404);
  });
});
