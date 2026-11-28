// Role checks (requireRole) exercised through the org routes:
// any member can read, only the owner can change org settings.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { createMembership, createOrganization, createUser } from '../../../test/factories.js';
import type { ErrorBody } from '../../../test/types.js';
import type { MembershipRole } from '../../middleware/rbac.js';

const app = buildTestApp();

let orgId: string;
const headers = {} as Record<MembershipRole | 'outsider', { Authorization: string }>;

beforeAll(async () => {
  const org = await createOrganization({ name: 'Role Test Org' });
  orgId = org.id;
  for (const role of ['owner', 'admin', 'member'] as const) {
    const user = await createUser();
    await createMembership({ userId: user.id, orgId, role });
    headers[role] = await authHeader(user.id);
  }
  // Belongs to a different org only.
  const outsider = await createUser();
  const otherOrg = await createOrganization();
  await createMembership({ userId: outsider.id, orgId: otherOrg.id, role: 'owner' });
  headers.outsider = await authHeader(outsider.id);
});

const errorCode = (body: unknown) => (body as ErrorBody).error.code;

describe('GET /api/orgs/:orgId', () => {
  it.each(['owner', 'admin', 'member'] as const)('is allowed for a %s', async (role) => {
    const res = await request(app).get(`/api/orgs/${orgId}`).set(headers[role]);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ organization: { id: orgId, name: 'Role Test Org' }, role });
  });

  it('returns 404 to a user from another org, hiding that the org exists', async () => {
    const res = await request(app).get(`/api/orgs/${orgId}`).set(headers.outsider);

    expect(res.status).toBe(404);
    expect(errorCode(res.body)).toBe('NOT_FOUND');
  });

  it('returns 404 for an id that is not a UUID', async () => {
    const res = await request(app).get('/api/orgs/not-a-uuid').set(headers.owner);

    expect(res.status).toBe(404);
  });

  it('requires authentication', async () => {
    const res = await request(app).get(`/api/orgs/${orgId}`);

    expect(res.status).toBe(401);
  });
});

describe('PATCH /api/orgs/:orgId (owner only)', () => {
  it.each(['admin', 'member'] as const)('is forbidden for a %s', async (role) => {
    const res = await request(app)
      .patch(`/api/orgs/${orgId}`)
      .set(headers[role])
      .send({ name: 'Hijacked' });

    expect(res.status).toBe(403);
    expect(errorCode(res.body)).toBe('FORBIDDEN');
  });

  it('lets the owner rename the org without changing its slug', async () => {
    const before = await request(app).get(`/api/orgs/${orgId}`).set(headers.owner);

    const res = await request(app)
      .patch(`/api/orgs/${orgId}`)
      .set(headers.owner)
      .send({ name: 'Renamed Org' });

    expect(res.status).toBe(200);
    const { organization } = res.body as { organization: { name: string; slug: string } };
    expect(organization.name).toBe('Renamed Org');
    expect(organization.slug).toBe(
      (before.body as { organization: { slug: string } }).organization.slug,
    );
  });

  it('validates the body', async () => {
    const res = await request(app)
      .patch(`/api/orgs/${orgId}`)
      .set(headers.owner)
      .send({ name: '' });

    expect(res.status).toBe(400);
  });
});
