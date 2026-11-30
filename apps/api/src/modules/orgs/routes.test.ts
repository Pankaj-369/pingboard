// The org routes: any member can read; owners and admins can change the status page slug;
// only the owner can rename the organisation.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { createMembership, createOrganization, createUser } from '../../../test/factories.js';
import { createOrganization as createOrganizationWithSlug } from './service.js';
import { testDb } from '../../../test/db.js';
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

const patchOrg = (role: keyof typeof headers, body: object, id = orgId) =>
  request(app).patch(`/api/orgs/${id}`).set(headers[role]).send(body);

const slugOf = (body: unknown) => (body as { organization: { slug: string } }).organization.slug;

describe('PATCH /api/orgs/:orgId: name (owner only)', () => {
  it.each(['admin', 'member'] as const)('is forbidden for a %s', async (role) => {
    const res = await patchOrg(role, { name: 'Hijacked' });

    expect(res.status).toBe(403);
    expect(errorCode(res.body)).toBe('FORBIDDEN');
  });

  it('lets the owner rename the org without changing its slug', async () => {
    const before = await request(app).get(`/api/orgs/${orgId}`).set(headers.owner);

    const res = await patchOrg('owner', { name: 'Renamed Org' });

    expect(res.status).toBe(200);
    const { organization } = res.body as { organization: { name: string; slug: string } };
    expect(organization.name).toBe('Renamed Org');
    expect(organization.slug).toBe(slugOf(before.body));
  });

  it('validates the body', async () => {
    expect((await patchOrg('owner', { name: '' })).status).toBe(400);
    expect((await patchOrg('owner', {})).status).toBe(400);
  });
});

describe('PATCH /api/orgs/:orgId: slug', () => {
  it.each(['owner', 'admin'] as const)('lets an %s change the slug', async (role) => {
    const slug = `${role}-picked-${Date.now()}`;

    const res = await patchOrg(role, { slug });

    expect(res.status).toBe(200);
    expect(slugOf(res.body)).toBe(slug);
  });

  it('is forbidden for a member, and hidden from outsiders', async () => {
    expect((await patchOrg('member', { slug: 'member-picked' })).status).toBe(403);
    expect((await patchOrg('outsider', { slug: 'outsider-picked' })).status).toBe(404);
  });

  it('does not let an admin rename the org by sending both fields', async () => {
    const res = await patchOrg('admin', { slug: 'admin-both-fields', name: 'Sneaky' });

    expect(res.status).toBe(403);
  });

  it.each([
    ['ab', 'too short'],
    ['a'.repeat(41), 'too long'],
    ['Acme', 'uppercase'],
    ['acme_corp', 'underscore'],
    ['-acme', 'leading hyphen'],
    ['acme-', 'trailing hyphen'],
    ['ac--me', 'double hyphen'],
    ['acme corp', 'space'],
  ])('rejects %j (%s)', async (slug) => {
    const res = await patchOrg('owner', { slug });

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('VALIDATION_ERROR');
  });

  it.each(['api', 'admin', 'status', 'login', 'register', 'app', 'www', 'settings'])(
    'rejects the reserved word %j',
    async (slug) => {
      const res = await patchOrg('owner', { slug });

      expect(res.status).toBe(400);
      expect((res.body as ErrorBody).error.issues?.[0]?.path).toEqual(['slug']);
    },
  );

  it("returns 409 for another organisation's slug", async () => {
    const taken = await createOrganization({ slug: `taken-${Date.now()}` });

    const res = await patchOrg('owner', { slug: taken.slug });

    expect(res.status).toBe(409);
    expect(errorCode(res.body)).toBe('SLUG_TAKEN');
  });

  it('gives the slug to exactly one of two orgs claiming it at the same moment', async () => {
    // Two orgs, each with its own owner, send the same slug concurrently.
    const owners = await Promise.all(
      [1, 2].map(async () => {
        const org = await createOrganization();
        const user = await createUser();
        await createMembership({ userId: user.id, orgId: org.id, role: 'owner' });
        return { orgId: org.id, auth: await authHeader(user.id) };
      }),
    );
    const slug = `contested-${Date.now()}`;

    const results = await Promise.all(
      owners.map(({ orgId: id, auth }) =>
        request(app).patch(`/api/orgs/${id}`).set(auth).send({ slug }),
      ),
    );

    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('createOrganization (registration)', () => {
  it('never gives a new org a reserved or too-short slug', async () => {
    const reserved = await createOrganizationWithSlug(testDb, 'API');
    const short = await createOrganizationWithSlug(testDb, 'Ab');

    expect(reserved.slug).toMatch(/^api-[0-9a-f]{4}$/);
    expect(short.slug).toMatch(/^ab-[0-9a-f]{4}$/);
  });
});
