import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  testDb,
  testRedis,
  testScheduler,
  testNotifier,
  testOrgEvents,
  testEvents,
  testKeyring,
} from '../test/db.js';
import type { ErrorBody } from '../test/types.js';
import { buildApp } from './app.js';

const app = buildApp({
  db: testDb,
  redis: testRedis,
  scheduler: testScheduler,
  notifier: testNotifier,
  orgEvents: testOrgEvents,
  events: testEvents,
  secrets: testKeyring,
});

describe('GET /healthz', () => {
  it('returns status ok', async () => {
    const res = await request(app).get('/healthz');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('sets a generated request id header', async () => {
    const res = await request(app).get('/healthz');

    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('reuses an incoming request id', async () => {
    const res = await request(app).get('/healthz').set('X-Request-Id', 'abc-123');

    expect(res.headers['x-request-id']).toBe('abc-123');
  });
});

describe('unknown routes and bad input', () => {
  it('returns a 404 in the standard error shape', async () => {
    const res = await request(app).get('/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route GET /does-not-exist not found' },
    });
  });

  it('returns 400 for a malformed JSON body', async () => {
    const res = await request(app)
      .post('/healthz')
      .set('Content-Type', 'application/json')
      .send('{"oops":');

    expect(res.status).toBe(400);
    expect((res.body as ErrorBody).error.code).toBe('INVALID_JSON');
  });
});
