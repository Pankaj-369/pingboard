// Incidents API: org-wide and per-monitor lists, filters, roles and tenant isolation.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import {
  createIncident,
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../../test/factories.js';
import type { ErrorBody } from '../../../test/types.js';
import type { IncidentWithMonitor } from './service.js';

const app = buildTestApp();

let orgA: string;
let orgB: string;
let monitorA1: string;
let monitorA2: string;
let monitorB: string;
/** Incident ids of org A, newest first. */
let incidentsA: { resolvedOld: string; openA2: string; resolvedA1: string };
let incidentB: string;
let memberA: { Authorization: string };
let ownerB: { Authorization: string };

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

beforeAll(async () => {
  orgA = (await createOrganization()).id;
  orgB = (await createOrganization()).id;
  monitorA1 = (await createMonitor({ orgId: orgA, name: 'API' })).id;
  monitorA2 = (await createMonitor({ orgId: orgA, name: 'Website' })).id;
  monitorB = (await createMonitor({ orgId: orgB, name: 'B secret' })).id;

  const resolvedOld = await createIncident({
    monitorId: monitorA1,
    startedAt: minutesAgo(300),
    resolvedAt: minutesAgo(290),
  });
  const resolvedA1 = await createIncident({
    monitorId: monitorA1,
    startedAt: minutesAgo(60),
    resolvedAt: minutesAgo(50),
  });
  const openA2 = await createIncident({ monitorId: monitorA2, startedAt: minutesAgo(5) });
  incidentsA = { resolvedOld: resolvedOld.id, openA2: openA2.id, resolvedA1: resolvedA1.id };
  incidentB = (await createIncident({ monitorId: monitorB, startedAt: minutesAgo(1) })).id;

  const alice = await createUser();
  await createMembership({ userId: alice.id, orgId: orgA, role: 'member' });
  memberA = await authHeader(alice.id);
  const bob = await createUser();
  await createMembership({ userId: bob.id, orgId: orgB, role: 'owner' });
  ownerB = await authHeader(bob.id);
});

const orgIncidentsUrl = (orgId: string) => `/api/orgs/${orgId}/incidents`;
const monitorIncidentsUrl = (orgId: string, monitorId: string) =>
  `/api/orgs/${orgId}/monitors/${monitorId}/incidents`;
const listOf = (body: unknown) => (body as { incidents: IncidentWithMonitor[] }).incidents;
const idsOf = (body: unknown) => listOf(body).map((i) => i.id);
const errorCode = (body: unknown) => (body as ErrorBody).error.code;

describe('GET /orgs/:orgId/incidents', () => {
  it('lists the org’s incidents across monitors, newest first, for any member', async () => {
    const res = await request(app).get(orgIncidentsUrl(orgA)).set(memberA);

    expect(res.status).toBe(200);
    expect(idsOf(res.body)).toEqual([
      incidentsA.openA2,
      incidentsA.resolvedA1,
      incidentsA.resolvedOld,
    ]);
    expect(listOf(res.body)[0]).toMatchObject({
      monitorId: monitorA2,
      monitorName: 'Website',
      resolvedAt: null,
      cause: expect.any(String) as unknown,
    });
  });

  it('filters by status', async () => {
    const open = await request(app)
      .get(orgIncidentsUrl(orgA))
      .query({ status: 'open' })
      .set(memberA);
    const resolved = await request(app)
      .get(orgIncidentsUrl(orgA))
      .query({ status: 'resolved' })
      .set(memberA);

    expect(idsOf(open.body)).toEqual([incidentsA.openA2]);
    expect(idsOf(resolved.body)).toEqual([incidentsA.resolvedA1, incidentsA.resolvedOld]);
  });

  it('applies the limit', async () => {
    const res = await request(app).get(orgIncidentsUrl(orgA)).query({ limit: 2 }).set(memberA);

    expect(idsOf(res.body)).toEqual([incidentsA.openA2, incidentsA.resolvedA1]);
  });

  it.each([{ limit: 0 }, { limit: 101 }, { limit: 'many' }, { status: 'closed' }])(
    'rejects an invalid query %o with 400',
    async (query) => {
      const res = await request(app).get(orgIncidentsUrl(orgA)).query(query).set(memberA);

      expect(res.status).toBe(400);
      expect(errorCode(res.body)).toBe('VALIDATION_ERROR');
    },
  );

  it('requires authentication', async () => {
    expect((await request(app).get(orgIncidentsUrl(orgA))).status).toBe(401);
  });
});

describe('GET /orgs/:orgId/monitors/:monitorId/incidents', () => {
  it('lists only that monitor’s incidents, newest first', async () => {
    const res = await request(app).get(monitorIncidentsUrl(orgA, monitorA1)).set(memberA);

    expect(res.status).toBe(200);
    expect(idsOf(res.body)).toEqual([incidentsA.resolvedA1, incidentsA.resolvedOld]);
  });

  it('returns an empty list for a monitor without incidents', async () => {
    const quiet = await createMonitor({ orgId: orgA });

    const res = await request(app).get(monitorIncidentsUrl(orgA, quiet.id)).set(memberA);

    expect(res.status).toBe(200);
    expect(listOf(res.body)).toEqual([]);
  });

  it.each(['00000000-0000-4000-8000-000000000000', 'not-a-uuid'])(
    'returns 404 for an unknown monitor id %s',
    async (id) => {
      const res = await request(app).get(monitorIncidentsUrl(orgA, id)).set(memberA);

      expect(res.status).toBe(404);
      expect(errorCode(res.body)).toBe('NOT_FOUND');
    },
  );
});

describe('tenant isolation', () => {
  it('org B never sees org A’s incidents in its own list', async () => {
    const res = await request(app).get(orgIncidentsUrl(orgB)).set(ownerB);

    expect(idsOf(res.body)).toEqual([incidentB]);
  });

  it('a member of A gets 404 on B’s incident list', async () => {
    const res = await request(app).get(orgIncidentsUrl(orgB)).set(memberA);

    expect(res.status).toBe(404);
  });

  it('a member of A gets 404 for B’s monitor, through either org’s URL', async () => {
    const viaOwnOrg = await request(app).get(monitorIncidentsUrl(orgA, monitorB)).set(memberA);
    const viaOtherOrg = await request(app).get(monitorIncidentsUrl(orgB, monitorB)).set(memberA);

    expect(viaOwnOrg.status).toBe(404);
    expect(viaOtherOrg.status).toBe(404);
    expect(JSON.stringify([viaOwnOrg.body, viaOtherOrg.body])).not.toContain(incidentB);
  });
});
