// The publisher against the real test Redis: a subscriber on the org's channel
// receives each event as JSON.
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testRedis } from '../../test/db.js';
import { createOrgEventPublisher, orgChannel, type OrgEvent } from './org-events.js';

const silent = pino({ level: 'silent' });
const orgId = '44444444-4444-4444-8444-444444444444';

// A connection in subscribe mode can't run other commands, so it needs its own.
const subscriber = testRedis.duplicate();
const received: unknown[] = [];

beforeAll(async () => {
  subscriber.on('message', (channel: string, message: string) => {
    if (channel === orgChannel(orgId)) received.push(JSON.parse(message));
  });
  await subscriber.subscribe(orgChannel(orgId));
});

afterAll(async () => {
  await subscriber.quit();
});

describe('createOrgEventPublisher', () => {
  it('publishes each event to org:<orgId> as JSON, dates as ISO strings', async () => {
    const checkedAt = new Date('2026-01-01T00:00:00.000Z');
    const event: OrgEvent = {
      type: 'check',
      monitorId: 'm1',
      status: 'up',
      check: { checkedAt, ok: true, statusCode: 200, responseTimeMs: 12, error: null },
    };

    await createOrgEventPublisher(testRedis, silent).publish(orgId, [event]);

    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toEqual({
      ...event,
      check: { ...event.check, checkedAt: '2026-01-01T00:00:00.000Z' },
    });
  });

  it('never throws when Redis fails', async () => {
    const broken = { publish: () => Promise.reject(new Error('Redis down')) };
    const publisher = createOrgEventPublisher(broken as never, silent);

    await expect(publisher.publish(orgId, [{} as OrgEvent])).resolves.toBeUndefined();
  });
});
