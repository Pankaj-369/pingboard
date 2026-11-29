// Proves one organisation can never read or change another organisation's monitors,
// whichever URL it tries. Two orgs, A and B, each with monitors; users of A attack B.
//
// Two ways in, both closed:
// 1. Use B's URL (/orgs/B/monitors/...) -> not a member of B -> 404 from requireRole.
// 2. Use your own org's URL with B's monitor id (/orgs/A/monitors/<B's id>) -> every
//    query is filtered by org id too -> no row matches -> 404, same as an unknown id.
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { testDb } from '../../../test/db.js';
import {
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../../test/factories.js';
import type { ErrorBody } from '../../../test/types.js';
import { monitors } from '../../db/schema.js';
import type { Monitor } from './service.js';

const app = buildTestApp();

let orgA: string;
let orgB: string;
let monitorA: Monitor;
let monitorB: Monitor;
/** Owner of org A only. */
let ownerA: { Authorization: string };
/** Owner of org B only. */
let ownerB: { Authorization: string };
/** Owner of org A and a plain member of org B. */
let ownerAMemberB: { Authorization: string };

beforeAll(async () => {
  orgA = (await createOrganization({ name: 'Org A' })).id;
  orgB = (await createOrganization({ name: 'Org B' })).id;

  monitorA = await createMonitor({ orgId: orgA, name: 'A secret', url: 'https://a.example' });
  monitorB = await createMonitor({ orgId: orgB, name: 'B secret', url: 'https://b.example' });
  await createMonitor({ orgId: orgB, name: 'B other', url: 'https://b2.example' });

  const alice = await createUser();
  await createMembership({ userId: alice.id, orgId: orgA, role: 'owner' });
  ownerA = await authHeader(alice.id);

  const bob = await createUser();
  await createMembership({ userId: bob.id, orgId: orgB, role: 'owner' });
  ownerB = await authHeader(bob.id);

  const carol = await createUser();
  await createMembership({ userId: carol.id, orgId: orgA, role: 'owner' });
  await createMembership({ userId: carol.id, orgId: orgB, role: 'member' });
  ownerAMemberB = await authHeader(carol.id);
});

const monitorsUrl = (orgId: string) => `/api/orgs/${orgId}/monitors`;
const monitorUrl = (orgId: string, monitorId: string) => `${monitorsUrl(orgId)}/${monitorId}`;
const errorCode = (body: unknown) => (body as ErrorBody).error.code;
const ids = (body: unknown) => (body as { monitors: Monitor[] }).monitors.map((m) => m.id).sort();

/**
 * Every request a user could make against one monitor. DELETE goes last: if isolation
 * ever broke, an earlier DELETE would remove the target and hide leaks in later actions.
 */
const ACTIONS = ['GET', 'PATCH', 'POST pause', 'POST resume', 'DELETE'] as const;
type Action = (typeof ACTIONS)[number];

function send(action: Action, url: string) {
  switch (action) {
    case 'GET':
      return request(app).get(url);
    case 'PATCH':
      return request(app).patch(url).send({ name: 'Hijacked', isPublic: true });
    case 'DELETE':
      return request(app).delete(url);
    case 'POST pause':
      return request(app).post(`${url}/pause`);
    case 'POST resume':
      return request(app).post(`${url}/resume`);
  }
}

/** Reads org B's monitor straight from the DB, bypassing the API. */
async function storedMonitorB(): Promise<Monitor | undefined> {
  const [row] = await testDb.select().from(monitors).where(eq(monitors.id, monitorB.id));
  return row;
}

describe('listing', () => {
  it("returns only the caller's own org's monitors", async () => {
    const resA = await request(app).get(monitorsUrl(orgA)).set(ownerA);
    const resB = await request(app).get(monitorsUrl(orgB)).set(ownerB);

    expect(resA.status).toBe(200);
    expect(ids(resA.body)).toEqual([monitorA.id]);
    expect(resB.status).toBe(200);
    expect(ids(resB.body)).not.toContain(monitorA.id);
    expect(ids(resB.body)).toHaveLength(2);
  });

  it("returns 404 when listing another org's monitors", async () => {
    const res = await request(app).get(monitorsUrl(orgB)).set(ownerA);

    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('B secret');
  });
});

describe("using another org's URL (/orgs/B/...)", () => {
  it.each(ACTIONS)('%s returns 404', async (action) => {
    const res = await send(action, monitorUrl(orgB, monitorB.id)).set(ownerA);

    expect(res.status).toBe(404);
    expect(errorCode(res.body)).toBe('NOT_FOUND');
  });

  it('cannot create a monitor in another org', async () => {
    const res = await request(app)
      .post(monitorsUrl(orgB))
      .set(ownerA)
      .send({ name: 'Planted', url: 'https://evil.example' });

    expect(res.status).toBe(404);
    const rows = await testDb.select().from(monitors).where(eq(monitors.name, 'Planted'));
    expect(rows).toHaveLength(0);
  });
});

describe("using your own org's URL with another org's monitor id (/orgs/A/monitors/<B id>)", () => {
  it.each(ACTIONS)('%s returns 404', async (action) => {
    const res = await send(action, monitorUrl(orgA, monitorB.id)).set(ownerA);

    expect(res.status).toBe(404);
    expect(errorCode(res.body)).toBe('NOT_FOUND');
    expect(JSON.stringify(res.body)).not.toContain('B secret');
  });

  it("leaves the other org's monitor completely unchanged", async () => {
    for (const action of ACTIONS) {
      await send(action, monitorUrl(orgA, monitorB.id)).set(ownerA);
    }

    expect(await storedMonitorB()).toEqual(monitorB);
  });

  it("answers exactly like an id that doesn't exist, so ids can't be probed", async () => {
    const otherOrgs = await request(app).get(monitorUrl(orgA, monitorB.id)).set(ownerA);
    const missing = await request(app)
      .get(monitorUrl(orgA, '00000000-0000-4000-8000-000000000000'))
      .set(ownerA);

    expect(otherOrgs.status).toBe(missing.status);
    expect(otherOrgs.body).toEqual(missing.body);
  });
});

describe('a user who belongs to both orgs', () => {
  it("can't use their owner role in A to change B's monitor", async () => {
    const res = await request(app)
      .patch(monitorUrl(orgA, monitorB.id))
      .set(ownerAMemberB)
      .send({ name: 'Hijacked' });

    expect(res.status).toBe(404);
    expect(await storedMonitorB()).toEqual(monitorB);
  });

  it('only gets their member rights in B: can read, cannot write', async () => {
    const read = await request(app).get(monitorUrl(orgB, monitorB.id)).set(ownerAMemberB);
    const write = await request(app).delete(monitorUrl(orgB, monitorB.id)).set(ownerAMemberB);

    expect(read.status).toBe(200);
    expect(write.status).toBe(403);
    expect(await storedMonitorB()).toEqual(monitorB);
  });
});

describe('creating', () => {
  it('puts the monitor in the org from the URL, ignoring an orgId in the body', async () => {
    const res = await request(app)
      .post(monitorsUrl(orgA))
      .set(ownerA)
      .send({ name: 'Mine', url: 'https://mine.example', orgId: orgB });

    expect(res.status).toBe(201);
    expect((res.body as { monitor: Monitor }).monitor.orgId).toBe(orgA);

    const listB = await request(app).get(monitorsUrl(orgB)).set(ownerB);
    expect(ids(listB.body)).toHaveLength(2);
  });
});
