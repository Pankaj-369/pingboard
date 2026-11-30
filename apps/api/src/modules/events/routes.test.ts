// The SSE stream over a real HTTP connection: supertest waits for a response to end,
// and this one never does, so the test listens on a port and reads the body as it arrives.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authHeader, buildTestApp } from '../../../test/app.js';
import { testRedis } from '../../../test/db.js';
import { createMembership, createOrganization, createUser } from '../../../test/factories.js';
import { orgChannel } from '../../lib/org-events.js';

let server: Server;
let baseUrl: string;
let orgId: string;
let otherOrgId: string;
let token: string;

beforeAll(async () => {
  server = buildTestApp().listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  orgId = (await createOrganization()).id;
  otherOrgId = (await createOrganization()).id;
  const user = await createUser();
  await createMembership({ userId: user.id, orgId, role: 'member' });
  token = (await authHeader(user.id)).Authorization.slice('Bearer '.length);
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const eventsUrl = (id: string, accessToken?: string) =>
  `${baseUrl}/api/orgs/${id}/events${accessToken ? `?access_token=${accessToken}` : ''}`;

/** How many Redis connections are subscribed to the org's channel. */
async function subscriberCount(id: string): Promise<number> {
  const [, count] = (await testRedis.pubsub('NUMSUB', orgChannel(id))) as [string, number];
  return count;
}

/** Opens the stream and collects its text as it arrives. */
async function openStream(id: string) {
  const abort = new AbortController();
  const res = await fetch(eventsUrl(id, token), { signal: abort.signal });
  let text = '';
  const decoder = new TextDecoder();
  void (async () => {
    try {
      for await (const chunk of res.body as AsyncIterable<Uint8Array>)
        text += decoder.decode(chunk, { stream: true });
    } catch {
      // Aborted by the test.
    }
  })();
  return { res, close: () => abort.abort(), text: () => text };
}

describe('GET /api/orgs/:orgId/events', () => {
  it('rejects a missing or invalid token with 401', async () => {
    const missing = await fetch(eventsUrl(orgId));
    const invalid = await fetch(eventsUrl(orgId, 'not-a-token'));

    expect(missing.status).toBe(401);
    expect(invalid.status).toBe(401);
  });

  it('returns 404 for an organisation the user is not a member of', async () => {
    const res = await fetch(eventsUrl(otherOrgId, token));

    expect(res.status).toBe(404);
  });

  it("streams the org's events and nothing from other orgs", async () => {
    const stream = await openStream(orgId);
    expect(stream.res.status).toBe(200);
    expect(stream.res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    await vi.waitFor(async () => expect(await subscriberCount(orgId)).toBe(1));

    await testRedis.publish(orgChannel(otherOrgId), JSON.stringify({ type: 'other' }));
    await testRedis.publish(orgChannel(orgId), JSON.stringify({ type: 'check', monitorId: 'm1' }));

    await vi.waitFor(() =>
      expect(stream.text()).toContain('data: {"type":"check","monitorId":"m1"}\n\n'),
    );
    expect(stream.text()).not.toContain('other');
    stream.close();
  });

  it('unsubscribes from Redis when the browser disconnects', async () => {
    const stream = await openStream(orgId);
    await vi.waitFor(async () => expect(await subscriberCount(orgId)).toBe(1));

    stream.close();

    await vi.waitFor(async () => expect(await subscriberCount(orgId)).toBe(0));
  });
});
