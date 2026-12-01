// Per-organisation quotas on monitors and alert channels, through the real API.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../test/app.js';
import {
  createAlertChannel,
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../test/factories.js';
import type { ErrorBody } from '../../test/types.js';
import { ORG_QUOTAS } from '../config/constants.js';

const app = buildTestApp();

/** An org with an owner, and that owner's Authorization header. */
async function orgWithOwner() {
  const [org, user] = await Promise.all([createOrganization(), createUser()]);
  await createMembership({ orgId: org.id, userId: user.id, role: 'owner' });
  return { orgId: org.id, headers: await authHeader(user.id) };
}

let full: Awaited<ReturnType<typeof orgWithOwner>>;
let other: Awaited<ReturnType<typeof orgWithOwner>>;
beforeAll(async () => {
  [full, other] = await Promise.all([orgWithOwner(), orgWithOwner()]);
});

const newMonitor = { name: 'Site', url: 'https://example.com' };
const newChannel = { type: 'email', name: 'Ops', to: 'ops@example.com' };

describe('monitor quota', () => {
  it(`allows ${ORG_QUOTAS.monitors} monitors per org and refuses one more`, async () => {
    const path = `/api/orgs/${full.orgId}/monitors`;
    for (let i = 1; i < ORG_QUOTAS.monitors; i++) await createMonitor({ orgId: full.orgId });

    await request(app).post(path).set(full.headers).send(newMonitor).expect(201);
    const res = await request(app).post(path).set(full.headers).send(newMonitor);

    expect(res.status).toBe(403);
    expect((res.body as ErrorBody).error).toEqual({
      code: 'QUOTA_EXCEEDED',
      message: `This organisation has reached its limit of ${ORG_QUOTAS.monitors} monitors. Delete one to add another.`,
    });
  });

  it('counts per org: another org can still create monitors', async () => {
    await request(app)
      .post(`/api/orgs/${other.orgId}/monitors`)
      .set(other.headers)
      .send(newMonitor)
      .expect(201);
  });
});

describe('alert channel quota', () => {
  it(`allows ${ORG_QUOTAS.alertChannels} channels per org and refuses one more`, async () => {
    const path = `/api/orgs/${full.orgId}/alert-channels`;
    for (let i = 1; i < ORG_QUOTAS.alertChannels; i++) {
      await createAlertChannel({ orgId: full.orgId });
    }

    await request(app).post(path).set(full.headers).send(newChannel).expect(201);
    const res = await request(app).post(path).set(full.headers).send(newChannel);

    expect(res.status).toBe(403);
    expect((res.body as ErrorBody).error.code).toBe('QUOTA_EXCEEDED');
  });

  it('counts per org: another org can still create channels', async () => {
    await request(app)
      .post(`/api/orgs/${other.orgId}/alert-channels`)
      .set(other.headers)
      .send(newChannel)
      .expect(201);
  });
});
