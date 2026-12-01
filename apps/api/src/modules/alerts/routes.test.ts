// Alert channels API: CRUD, secret handling, validation, roles, the test notification
// and isolation between organisations.
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { testDb, testKeyring } from '../../../test/db.js';
import {
  createAlertChannel,
  createMembership,
  createOrganization,
  createUser,
} from '../../../test/factories.js';
import { startTestServer, type TestServer } from '../../../test/http-server.js';
import type { ErrorBody } from '../../../test/types.js';
import { alertChannels } from '../../db/schema.js';
import { decryptSecret } from '../../lib/secret-box.js';
import type { MembershipRole } from '../../middleware/rbac.js';
import { verifyWebhookSignature } from '../../lib/webhook-signature.js';
import type { PublicAlertChannel } from './service.js';

const app = buildTestApp();

let orgId: string;
let otherOrgId: string;
let base: string;
const headers = {} as Record<MembershipRole, { Authorization: string }>;
let server: TestServer;

beforeAll(async () => {
  server = await startTestServer();
  orgId = (await createOrganization()).id;
  otherOrgId = (await createOrganization()).id;
  base = `/api/orgs/${orgId}/alert-channels`;
  for (const role of ['owner', 'admin', 'member'] as const) {
    const user = await createUser();
    await createMembership({ userId: user.id, orgId, role });
    headers[role] = await authHeader(user.id);
  }
});

afterAll(async () => {
  await server.close();
});

const channelOf = (body: unknown) => (body as { channel: PublicAlertChannel }).channel;
const errorCode = (body: unknown) => (body as ErrorBody).error.code;
const stored = async (id: string) =>
  (await testDb.select().from(alertChannels).where(eq(alertChannels.id, id)))[0]!;

describe('POST /alert-channels', () => {
  it('creates a webhook channel and returns its secret once', async () => {
    const res = await request(app).post(base).set(headers.admin).send({
      type: 'webhook',
      name: 'Slack #ops',
      url: 'https://hooks.slack.com/services/T0/B0/xyz',
    });

    expect(res.status).toBe(201);
    const { secret } = res.body as { secret: string };
    expect(secret).toMatch(/^whsec_/);
    expect(channelOf(res.body)).toMatchObject({
      orgId,
      type: 'webhook',
      name: 'Slack #ops',
      enabled: true,
      // The URL is a secret too: only its origin is shown.
      config: { url: 'https://hooks.slack.com/…' },
    });
    expect(JSON.stringify(channelOf(res.body))).not.toContain(secret);

    // The URL and the secret are stored only encrypted, never in plaintext.
    const { config } = await stored(channelOf(res.body).id);
    expect(config).toEqual({
      url: expect.stringMatching(/^enc:v1:/) as unknown,
      secret: expect.stringMatching(/^enc:v1:/) as unknown,
    });
    expect(JSON.stringify(config)).not.toContain(secret);
    expect(JSON.stringify(config)).not.toContain('hooks.slack.com');
    expect('url' in config && decryptSecret(config.url, testKeyring)).toBe(
      'https://hooks.slack.com/services/T0/B0/xyz',
    );
    expect('secret' in config && decryptSecret(config.secret, testKeyring)).toBe(secret);
  });

  it('creates an email channel (no secret)', async () => {
    const res = await request(app)
      .post(base)
      .set(headers.owner)
      .send({ type: 'email', name: 'On-call', to: 'oncall@example.com', enabled: false });

    expect(res.status).toBe(201);
    expect(res.body).not.toHaveProperty('secret');
    expect(channelOf(res.body)).toMatchObject({
      type: 'email',
      enabled: false,
      config: { to: 'oncall@example.com' },
    });
  });

  it.each([
    ['no type', { name: 'X', url: 'https://hooks.example.com' }],
    ['unknown type', { type: 'sms', name: 'X', to: '+441234' }],
    ['webhook without url', { type: 'webhook', name: 'X' }],
    ['non-http url', { type: 'webhook', name: 'X', url: 'ftp://hooks.example.com' }],
    ['invalid email', { type: 'email', name: 'X', to: 'not-an-email' }],
    ['empty name', { type: 'email', name: ' ', to: 'a@example.com' }],
  ])('rejects %s with 400', async (_label, body) => {
    const res = await request(app).post(base).set(headers.owner).send(body);

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('VALIDATION_ERROR');
  });

  it('refuses a webhook URL that points at a private address (SSRF guard)', async () => {
    const res = await request(app)
      .post(base)
      .set(headers.owner)
      .send({ type: 'webhook', name: 'X', url: 'http://localhost:8080/hook' });

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('UNSAFE_URL');
  });
});

describe('GET /alert-channels and /alert-channels/:id', () => {
  it('lists the org’s channels for any member, without secrets or full webhook URLs', async () => {
    const channel = await createAlertChannel({
      orgId,
      config: { url: 'https://hooks.example.com/very/secret/path', secret: 'whsec_listed' },
    });

    const res = await request(app).get(base).set(headers.member);

    expect(res.status).toBe(200);
    const listed = (res.body as { channels: PublicAlertChannel[] }).channels;
    expect(listed.find((c) => c.id === channel.id)?.config).toEqual({
      url: 'https://hooks.example.com/…',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/whsec_|very\/secret/);
  });

  it('gets one channel; unknown and malformed ids are 404', async () => {
    const channel = await createAlertChannel({ orgId });

    expect((await request(app).get(`${base}/${channel.id}`).set(headers.member)).status).toBe(200);
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      const res = await request(app).get(`${base}/${id}`).set(headers.member);
      expect(res.status).toBe(404);
    }
  });
});

describe('PATCH /alert-channels/:id', () => {
  it('renames and disables a channel', async () => {
    const channel = await createAlertChannel({ orgId });

    const res = await request(app)
      .patch(`${base}/${channel.id}`)
      .set(headers.admin)
      .send({ name: 'Renamed', enabled: false });

    expect(res.status).toBe(200);
    expect(channelOf(res.body)).toMatchObject({ name: 'Renamed', enabled: false });
  });

  it('changes a webhook URL but keeps the secret', async () => {
    const channel = await createAlertChannel({ orgId });

    await request(app)
      .patch(`${base}/${channel.id}`)
      .set(headers.admin)
      .send({ url: 'https://new-hooks.example.com/x' })
      .expect(200);

    const { config } = await stored(channel.id);
    expect(JSON.stringify(config)).not.toContain('new-hooks');
    expect('url' in config && decryptSecret(config.url, testKeyring)).toBe(
      'https://new-hooks.example.com/x',
    );
    expect('secret' in config && decryptSecret(config.secret, testKeyring)).toBe('whsec_factory');
  });

  it('changes an email address', async () => {
    const channel = await createAlertChannel({
      orgId,
      type: 'email',
      config: { to: 'a@example.com' },
    });

    await request(app)
      .patch(`${base}/${channel.id}`)
      .set(headers.admin)
      .send({ to: 'b@example.com' })
      .expect(200);

    expect((await stored(channel.id)).config).toEqual({ to: 'b@example.com' });
  });

  it('rejects a field that belongs to the other channel type', async () => {
    const webhook = await createAlertChannel({ orgId });
    const email = await createAlertChannel({
      orgId,
      type: 'email',
      config: { to: 'a@example.com' },
    });

    const toOnWebhook = await request(app)
      .patch(`${base}/${webhook.id}`)
      .set(headers.owner)
      .send({ to: 'x@example.com' });
    const urlOnEmail = await request(app)
      .patch(`${base}/${email.id}`)
      .set(headers.owner)
      .send({ url: 'https://hooks.example.com' });

    expect([toOnWebhook.status, urlOnEmail.status]).toEqual([400, 400]);
    expect(errorCode(toOnWebhook.body)).toBe('INVALID_FIELD');
    expect(errorCode(urlOnEmail.body)).toBe('INVALID_FIELD');
  });

  it('refuses a new webhook URL that points at a private address', async () => {
    const channel = await createAlertChannel({ orgId });

    const res = await request(app)
      .patch(`${base}/${channel.id}`)
      .set(headers.owner)
      .send({ url: 'http://metadata.internal/latest' });

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('UNSAFE_URL');
  });

  it('rejects an empty patch', async () => {
    const channel = await createAlertChannel({ orgId });

    const res = await request(app).patch(`${base}/${channel.id}`).set(headers.owner).send({});

    expect(res.status).toBe(400);
  });
});

describe('DELETE /alert-channels/:id', () => {
  it('deletes the channel', async () => {
    const channel = await createAlertChannel({ orgId });

    expect((await request(app).delete(`${base}/${channel.id}`).set(headers.admin)).status).toBe(
      204,
    );
    expect((await request(app).get(`${base}/${channel.id}`).set(headers.admin)).status).toBe(404);
  });
});

describe('POST /alert-channels/:id/test', () => {
  it('sends a signed test webhook right away', async () => {
    // Inserted directly: the API would refuse a localhost URL (SSRF guard).
    const channel = await createAlertChannel({
      orgId,
      config: { url: `${server.url}/status/200`, secret: 'whsec_test-endpoint' },
    });

    const res = await request(app).post(`${base}/${channel.id}/test`).set(headers.admin);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ delivered: true });
    const received = server.requests.at(-1)!;
    expect(JSON.parse(received.body)).toMatchObject({ event: 'test' });
    expect(
      verifyWebhookSignature({
        secret: 'whsec_test-endpoint',
        body: received.body,
        timestamp: received.headers['x-pingboard-timestamp'] as string,
        signature: received.headers['x-pingboard-signature'] as string,
      }),
    ).toBe(true);
  });

  it('sends a test email', async () => {
    const channel = await createAlertChannel({
      orgId,
      type: 'email',
      config: { to: 'a@example.com' },
    });

    const res = await request(app).post(`${base}/${channel.id}/test`).set(headers.admin);

    expect(res.status).toBe(200);
  });

  it('reports a receiver failure as 502 DELIVERY_FAILED', async () => {
    const channel = await createAlertChannel({
      orgId,
      config: { url: `${server.url}/status/500`, secret: 'whsec_x' },
    });

    const res = await request(app).post(`${base}/${channel.id}/test`).set(headers.admin);

    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: { code: 'DELIVERY_FAILED', message: 'Webhook responded with status 500' },
    });
  });
});

describe('roles', () => {
  it.each([
    [
      'create',
      (id: string) =>
        request(app)
          .post(base)
          .send({ type: 'email', name: 'X', to: `${id}@example.com` }),
    ],
    ['update', (id: string) => request(app).patch(`${base}/${id}`).send({ name: 'X' })],
    ['delete', (id: string) => request(app).delete(`${base}/${id}`)],
    ['test', (id: string) => request(app).post(`${base}/${id}/test`)],
  ])('a member cannot %s', async (_action, send) => {
    const channel = await createAlertChannel({ orgId });

    const res = await send(channel.id).set(headers.member);

    expect(res.status).toBe(403);
  });
});

describe('tenant isolation', () => {
  it('another org’s channel is a 404 for every action, through either org’s URL', async () => {
    const theirs = await createAlertChannel({ orgId: otherOrgId, name: 'Their channel' });
    const urls = [`${base}/${theirs.id}`, `/api/orgs/${otherOrgId}/alert-channels/${theirs.id}`];

    for (const url of urls) {
      const responses = await Promise.all([
        request(app).get(url).set(headers.owner),
        request(app).patch(url).set(headers.owner).send({ name: 'Hijacked' }),
        request(app).post(`${url}/test`).set(headers.owner),
      ]);
      expect(responses.map((r) => r.status)).toEqual([404, 404, 404]);
    }
    const deletes = await Promise.all(
      urls.map((url) => request(app).delete(url).set(headers.owner)),
    );
    expect(deletes.map((r) => r.status)).toEqual([404, 404]);

    expect(await stored(theirs.id)).toMatchObject({ name: 'Their channel' });
    const list = await request(app).get(base).set(headers.owner);
    expect(JSON.stringify(list.body)).not.toContain(theirs.id);
  });
});
