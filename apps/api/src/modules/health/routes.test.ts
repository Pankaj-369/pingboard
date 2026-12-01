import { Registry } from 'prom-client';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import {
  testDb,
  testRedis,
  testScheduler,
  testNotifier,
  testOrgEvents,
  testEvents,
  testKeyring,
} from '../../../test/db.js';
import { buildApp } from '../../app.js';

describe('GET /readyz', () => {
  it('returns 200 when Postgres and Redis are reachable', async () => {
    const app = buildApp({
      db: testDb,
      redis: testRedis,
      scheduler: testScheduler,
      notifier: testNotifier,
      orgEvents: testOrgEvents,
      events: testEvents,
      secrets: testKeyring,
      metrics: new Registry(),
    });

    const res = await request(app).get('/readyz');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  describe('when Redis is down', () => {
    // Nothing listens on port 1. No retries or offline queue, so commands fail at once.
    const deadRedis = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    deadRedis.on('error', () => {});
    afterAll(() => deadRedis.disconnect());

    it('returns 503 and names the failing dependency', async () => {
      const app = buildApp({
        db: testDb,
        redis: deadRedis,
        scheduler: testScheduler,
        notifier: testNotifier,
        orgEvents: testOrgEvents,
        events: testEvents,
        secrets: testKeyring,
        metrics: new Registry(),
      });

      const res = await request(app).get('/readyz');

      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        status: 'unavailable',
        checks: { database: 'ok', redis: 'error' },
      });
    });
  });
});
