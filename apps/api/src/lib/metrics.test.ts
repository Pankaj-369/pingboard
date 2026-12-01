// Metrics: the API's GET /metrics and the worker's metrics app. Auth (404 without a
// configured token, 401 without the right one) and the Prometheus text they serve.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/app.js';
import { testAlertsQueue, testChecksQueue } from '../../test/db.js';
import {
  createAlertChannel,
  createAlertDelivery,
  createIncident,
  createMonitor,
  createOrganization,
} from '../../test/factories.js';
import { createMetricsApp, createWorkerMetrics, tokensMatch } from './metrics.js';

const token = 'test-metrics-token-0123456789';
const bearer = { Authorization: `Bearer ${token}` };

describe('tokensMatch', () => {
  it('compares tokens of any length', () => {
    expect(tokensMatch(token, token)).toBe(true);
    expect(tokensMatch(token, `${token}x`)).toBe(false);
    expect(tokensMatch('', token)).toBe(false);
  });
});

describe('API GET /metrics', () => {
  const app = buildTestApp({ metricsToken: token });

  beforeAll(async () => {
    const orgId = (await createOrganization()).id;
    const monitor = await createMonitor({ orgId });
    const open = await createIncident({ monitorId: monitor.id });
    await createIncident({
      monitorId: monitor.id,
      startedAt: new Date(Date.now() - 60_000),
      resolvedAt: new Date(),
    });
    const channel = await createAlertChannel({ orgId });
    await createAlertDelivery({ channelId: channel.id, incidentId: open.id, status: 'sent' });
    await createAlertDelivery({
      channelId: channel.id,
      incidentId: open.id,
      event: 'resolved',
      status: 'failed',
    });
    await testChecksQueue.add('check', { monitorId: monitor.id });
    await testAlertsQueue.add('alert', { deliveryId: open.id });
  });

  it('does not exist when no token is configured', async () => {
    const res = await request(buildTestApp({ metricsToken: undefined }))
      .get('/metrics')
      .set(bearer);

    expect(res.status).toBe(404);
  });

  it.each([
    ['no Authorization header', {}],
    ['a wrong token', { Authorization: 'Bearer wrong-token-wrong-token-wrong' }],
    ['the token without "Bearer"', { Authorization: token }],
  ])('refuses %s', async (_label, headers) => {
    expect((await request(app).get('/metrics').set(headers)).status).toBe(401);
  });

  it('serves queue depth, alert deliveries by status and open incidents', async () => {
    const res = await request(app).get('/metrics').set(bearer);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
    const text = res.text;
    expect(text).toContain('pingboard_queue_jobs{queue="checks",state="waiting"} 1');
    expect(text).toContain('pingboard_queue_jobs{queue="alerts",state="waiting"} 1');
    expect(text).toContain('pingboard_queue_jobs{queue="checks",state="failed"} 0');
    expect(text).toContain('pingboard_alert_deliveries{status="sent"} 1');
    expect(text).toContain('pingboard_alert_deliveries{status="failed"} 1');
    expect(text).toContain('pingboard_alert_deliveries{status="pending"} 0');
    expect(text).toContain('pingboard_open_incidents 1');
  });
});

describe('worker metrics', () => {
  it('counts checks by result and records their duration, behind the token', async () => {
    const metrics = createWorkerMetrics();
    metrics.recordCheck({ ok: true, errorCode: null, durationMs: 80 });
    metrics.recordCheck({ ok: true, errorCode: null, durationMs: 300 });
    metrics.recordCheck({ ok: false, errorCode: 'TIMEOUT', durationMs: 10_000 });
    const app = createMetricsApp(metrics.registry, token);

    expect((await request(app).get('/metrics')).status).toBe(401);
    const res = await request(app).get('/metrics').set(bearer);

    expect(res.status).toBe(200);
    const text = res.text;
    expect(text).toContain('pingboard_checks_total{result="ok",error_code=""} 2');
    expect(text).toContain('pingboard_checks_total{result="failed",error_code="TIMEOUT"} 1');
    // Histogram buckets are cumulative: 80 ms is ≤ 0.1 s, both ok checks are ≤ 0.5 s.
    expect(text).toContain('pingboard_check_duration_seconds_bucket{le="0.1",result="ok"} 1');
    expect(text).toContain('pingboard_check_duration_seconds_bucket{le="0.5",result="ok"} 2');
    expect(text).toContain('pingboard_check_duration_seconds_count{result="failed"} 1');
    expect(text).toContain('pingboard_check_duration_seconds_sum{result="ok"} 0.38');
  });

  it('is off (404) without a token', async () => {
    const app = createMetricsApp(createWorkerMetrics().registry, undefined);

    expect((await request(app).get('/metrics').set(bearer)).status).toBe(404);
  });
});
