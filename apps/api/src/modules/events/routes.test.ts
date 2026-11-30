// The live-events stream over a real HTTP connection: supertest waits for a response to
// end, and this one never does, so the test listens on a port and reads the body as it
// arrives.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { testRedis } from '../../../test/db.js';
import { createMembership, createOrganization, createUser } from '../../../test/factories.js';
import { sha256 } from '../../lib/crypto.js';
import { orgChannel } from '../../lib/org-events.js';

let server: Server;
let baseUrl: string;
let orgId: string;
let secondOrgId: string;
let outsiderOrgId: string;
let auth: { Authorization: string };

beforeAll(async () => {
  server = buildTestApp().listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  orgId = (await createOrganization()).id;
  secondOrgId = (await createOrganization()).id;
  outsiderOrgId = (await createOrganization()).id;
  const user = await createUser();
  await createMembership({ userId: user.id, orgId, role: 'member' });
  await createMembership({ userId: user.id, orgId: secondOrgId, role: 'member' });
  auth = await authHeader(user.id);
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const eventsUrl = (id: string) => `${baseUrl}/api/orgs/${id}/events`;

const requestTicket = (id: string, headers: Record<string, string> = auth) =>
  fetch(`${eventsUrl(id)}/ticket`, { method: 'POST', headers });

async function getTicket(id: string): Promise<string> {
  const res = await requestTicket(id);
  expect(res.status).toBe(201);
  return ((await res.json()) as { ticket: string }).ticket;
}

/** How many Redis connections are subscribed to the org's channel. */
async function subscriberCount(id: string): Promise<number> {
  const [, count] = (await testRedis.pubsub('NUMSUB', orgChannel(id))) as [string, number];
  return count;
}

/** Opens the stream with a ticket and collects its text as it arrives. */
async function openStream(id: string, ticket: string, base = baseUrl) {
  const abort = new AbortController();
  const res = await fetch(`${base}/api/orgs/${id}/events?ticket=${ticket}`, {
    signal: abort.signal,
  });
  let text = '';
  const decoder = new TextDecoder();
  // true when the server ended the response, false when the test aborted it.
  const ended = (async () => {
    try {
      for await (const chunk of res.body as AsyncIterable<Uint8Array>)
        text += decoder.decode(chunk, { stream: true });
      return true;
    } catch {
      return false;
    }
  })();
  return { res, ended, close: () => abort.abort(), text: () => text };
}

describe('POST /api/orgs/:orgId/events/ticket', () => {
  it('requires a Bearer token', async () => {
    const res = await requestTicket(orgId, {});

    expect(res.status).toBe(401);
  });

  it('returns 404 for an organisation the user is not a member of', async () => {
    const res = await requestTicket(outsiderOrgId);

    expect(res.status).toBe(404);
  });
});

describe('GET /api/orgs/:orgId/events', () => {
  it('rejects a missing or unknown ticket with 401', async () => {
    const missing = await fetch(eventsUrl(orgId));
    const unknown = await fetch(`${eventsUrl(orgId)}?ticket=made-up`);

    expect(missing.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_TICKET',
    );
  });

  it("streams the ticket's org events and nothing from other orgs", async () => {
    const stream = await openStream(orgId, await getTicket(orgId));
    expect(stream.res.status).toBe(200);
    expect(stream.res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    await vi.waitFor(async () => expect(await subscriberCount(orgId)).toBe(1));

    await testRedis.publish(orgChannel(secondOrgId), JSON.stringify({ type: 'other' }));
    await testRedis.publish(orgChannel(orgId), JSON.stringify({ type: 'check', monitorId: 'm1' }));

    await vi.waitFor(() =>
      expect(stream.text()).toContain('data: {"type":"check","monitorId":"m1"}\n\n'),
    );
    expect(stream.text()).not.toContain('other');
    stream.close();
    await vi.waitFor(async () => expect(await subscriberCount(orgId)).toBe(0));
  });

  it('rejects a ticket that was already used', async () => {
    const ticket = await getTicket(orgId);
    const first = await openStream(orgId, ticket);
    expect(first.res.status).toBe(200);
    first.close();

    const reused = await fetch(`${eventsUrl(orgId)}?ticket=${ticket}`);

    expect(reused.status).toBe(401);
  });

  it('rejects an expired ticket', async () => {
    const ticket = await getTicket(orgId);
    // Fast-forward the 30 s lifetime: let it expire in 1 ms.
    await testRedis.pexpire(`sse-ticket:${sha256(ticket)}`, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const res = await fetch(`${eventsUrl(orgId)}?ticket=${ticket}`);

    expect(res.status).toBe(401);
  });

  it('rejects a ticket for another org, even one the user belongs to', async () => {
    const ticketForSecondOrg = await getTicket(secondOrgId);

    const res = await fetch(`${eventsUrl(orgId)}?ticket=${ticketForSecondOrg}`);

    expect(res.status).toBe(401);
    expect(await subscriberCount(orgId)).toBe(0);
  });

  it('unsubscribes from Redis when the browser disconnects', async () => {
    const stream = await openStream(orgId, await getTicket(orgId));
    await vi.waitFor(async () => expect(await subscriberCount(orgId)).toBe(1));

    stream.close();

    await vi.waitFor(async () => expect(await subscriberCount(orgId)).toBe(0));
  });
});

describe('stream lifetime', () => {
  it('ends every stream after the maximum age, so clients reconnect with a new ticket', async () => {
    const shortLived = buildTestApp({ sseMaxAgeMs: 200 }).listen(0);
    try {
      const base = `http://127.0.0.1:${(shortLived.address() as AddressInfo).port}`;
      const stream = await openStream(orgId, await getTicket(orgId), base);
      expect(stream.res.status).toBe(200);

      await expect(stream.ended).resolves.toBe(true);
      await vi.waitFor(async () => expect(await subscriberCount(orgId)).toBe(0));
    } finally {
      shortLived.closeAllConnections();
      await new Promise((resolve) => shortLived.close(resolve));
    }
  });
});
