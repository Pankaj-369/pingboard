// Rate limits through the real app: the general /api limit, the per-user limits on
// "send a test notification" and live-events tickets, the per-IP limit on opening the
// stream, and how TRUST_PROXY decides which IP a limit counts.
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../test/app.js';
import { testRedis } from '../../test/db.js';
import {
  createAlertChannel,
  createMembership,
  createOrganization,
  createUser,
} from '../../test/factories.js';
import type { ErrorBody } from '../../test/types.js';
import { CHANNEL_TEST_RATE_LIMIT } from '../config/constants.js';

const tiny = (limit: number) => ({ limit, windowMs: 60_000 });

let orgId: string;
let channelId: string;
let alice: { Authorization: string };
let bob: { Authorization: string };

beforeAll(async () => {
  const org = await createOrganization();
  orgId = org.id;
  const [a, b] = await Promise.all([createUser(), createUser()]);
  await createMembership({ orgId, userId: a.id, role: 'owner' });
  await createMembership({ orgId, userId: b.id, role: 'admin' });
  [alice, bob] = await Promise.all([authHeader(a.id), authHeader(b.id)]);
  // Email, so test notifications go to the JSON transport instead of the network.
  const channel = await createAlertChannel({
    orgId,
    type: 'email',
    config: { to: 'ops@example.com' },
  });
  channelId = channel.id;
});

// Counters live in Redis; every test starts from zero.
beforeEach(async () => {
  await testRedis.flushdb();
});

const expectRateLimited = (res: request.Response) => {
  expect(res.status).toBe(429);
  expect((res.body as ErrorBody).error.code).toBe('RATE_LIMITED');
};

describe('general /api limit', () => {
  it('limits every /api route per IP, but not the health checks', async () => {
    const app = buildTestApp({ apiRateLimit: tiny(2) });

    await request(app).get('/api/nothing-here').expect(404);
    await request(app).get('/api/orgs').expect(401);
    expectRateLimited(await request(app).get('/api/orgs'));

    await request(app).get('/healthz').expect(200);
  });
});

describe('POST /alert-channels/:id/test', () => {
  it(`allows ${CHANNEL_TEST_RATE_LIMIT.limit} per minute per user`, async () => {
    const app = buildTestApp({ channelTestRateLimit: CHANNEL_TEST_RATE_LIMIT });
    const send = (headers: { Authorization: string }) =>
      request(app).post(`/api/orgs/${orgId}/alert-channels/${channelId}/test`).set(headers);

    for (let i = 0; i < CHANNEL_TEST_RATE_LIMIT.limit; i++) await send(alice).expect(200);
    expectRateLimited(await send(alice));

    // Another user (same IP, same org) has their own allowance.
    await send(bob).expect(200);
  });
});

describe('live events', () => {
  it('limits ticket requests per user', async () => {
    const app = buildTestApp({ eventsRateLimit: tiny(2) });
    const ticket = (headers: { Authorization: string }) =>
      request(app).post(`/api/orgs/${orgId}/events/ticket`).set(headers);

    await ticket(alice).expect(201);
    await ticket(alice).expect(201);
    expectRateLimited(await ticket(alice));
    await ticket(bob).expect(201);
  });

  it('limits opening the stream per IP', async () => {
    const app = buildTestApp({ eventsRateLimit: tiny(2) });
    const open = () => request(app).get(`/api/orgs/${orgId}/events?ticket=made-up`);

    await open().expect(401);
    await open().expect(401);
    expectRateLimited(await open());
  });
});

describe('TRUST_PROXY and the client IP', () => {
  const from = (app: ReturnType<typeof buildTestApp>, ip: string) =>
    request(app).get('/api/nothing-here').set('X-Forwarded-For', ip);

  it('with TRUST_PROXY=1, counts each X-Forwarded-For client separately', async () => {
    const app = buildTestApp({ apiRateLimit: tiny(1), trustProxy: 1 });

    await from(app, '198.51.100.1').expect(404);
    await from(app, '198.51.100.2').expect(404);
    expectRateLimited(await from(app, '198.51.100.1'));
  });

  it('without it, ignores X-Forwarded-For so a client cannot pick a fresh IP', async () => {
    const app = buildTestApp({ apiRateLimit: tiny(1), trustProxy: 0 });

    await from(app, '198.51.100.1').expect(404);
    expectRateLimited(await from(app, '198.51.100.2'));
  });
});
