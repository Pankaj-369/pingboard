// GET /alert-deliveries: the org's recent deliveries with channel and monitor names.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import {
  createAlertChannel,
  createAlertDelivery,
  createIncident,
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../../test/factories.js';
import type { DeliveryWithContext } from './service.js';

const app = buildTestApp();

let orgId: string;
let headers: { Authorization: string };
const ids: Record<string, string> = {};

beforeAll(async () => {
  orgId = (await createOrganization()).id;
  const user = await createUser();
  await createMembership({ userId: user.id, orgId, role: 'member' });
  headers = await authHeader(user.id);

  const monitor = await createMonitor({ orgId, name: 'Checkout' });
  const incident = await createIncident({ monitorId: monitor.id });
  const channel = await createAlertChannel({ orgId, name: 'Ops webhook' });
  ids.older = (
    await createAlertDelivery({
      channelId: channel.id,
      incidentId: incident.id,
      event: 'opened',
      status: 'sent',
      attempts: 1,
      createdAt: new Date(Date.now() - 60_000),
    })
  ).id;
  ids.newer = (
    await createAlertDelivery({
      channelId: channel.id,
      incidentId: incident.id,
      event: 'resolved',
      status: 'failed',
      attempts: 5,
      lastError: 'HTTP 500',
    })
  ).id;

  // Another org's delivery, which must never show up.
  const otherOrgId = (await createOrganization()).id;
  const otherMonitor = await createMonitor({ orgId: otherOrgId });
  await createAlertDelivery({
    channelId: (await createAlertChannel({ orgId: otherOrgId })).id,
    incidentId: (await createIncident({ monitorId: otherMonitor.id })).id,
  });
});

const deliveriesOf = (body: unknown) => (body as { deliveries: DeliveryWithContext[] }).deliveries;

describe('GET /api/orgs/:orgId/alert-deliveries', () => {
  it("lists the org's deliveries newest first, with channel and monitor names", async () => {
    const res = await request(app).get(`/api/orgs/${orgId}/alert-deliveries`).set(headers);

    expect(res.status).toBe(200);
    const deliveries = deliveriesOf(res.body);
    expect(deliveries.map((d) => d.id)).toEqual([ids.newer, ids.older]);
    expect(deliveries[0]).toMatchObject({
      event: 'resolved',
      status: 'failed',
      attempts: 5,
      lastError: 'HTTP 500',
      channelName: 'Ops webhook',
      channelType: 'webhook',
      monitorName: 'Checkout',
    });
    // Nothing from the channel's config (webhook URL, signing secret) is included.
    expect(JSON.stringify(res.body)).not.toContain('whsec_');
  });

  it('honours the limit', async () => {
    const res = await request(app).get(`/api/orgs/${orgId}/alert-deliveries?limit=1`).set(headers);

    expect(deliveriesOf(res.body).map((d) => d.id)).toEqual([ids.newer]);
  });

  it('returns 404 for an organisation the user is not a member of', async () => {
    const outsider = await authHeader((await createUser()).id);

    const res = await request(app).get(`/api/orgs/${orgId}/alert-deliveries`).set(outsider);

    expect(res.status).toBe(404);
  });
});
