// The publisher and the subscriber against the real test Redis.
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testRedis } from '../../test/db.js';
import {
  createOrgEventPublisher,
  createOrgEventSubscriber,
  orgChannel,
  type OrgEvent,
  type OrgEventListener,
} from './org-events.js';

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

describe('createOrgEventSubscriber', () => {
  const hubOrg = '55555555-5555-4555-8555-555555555555';
  // A connection of its own, as in production: subscribe mode blocks other commands.
  const hub = createOrgEventSubscriber(testRedis.duplicate());
  afterAll(() => hub.close());

  function recordingListener() {
    const messages: string[] = [];
    const listener: OrgEventListener & { ended: boolean } = {
      ended: false,
      send: (message) => messages.push(message),
      end: () => {
        listener.ended = true;
      },
    };
    return { listener, messages };
  }

  const redisSubscribers = async () =>
    ((await testRedis.pubsub('NUMSUB', orgChannel(hubOrg))) as [string, number])[1];

  it('shares one Redis subscription per org and drops it after the last listener', async () => {
    const a = recordingListener();
    const b = recordingListener();
    const offA = await hub.subscribe(hubOrg, a.listener);
    const offB = await hub.subscribe(hubOrg, b.listener);
    expect(await redisSubscribers()).toBe(1);

    await testRedis.publish(orgChannel(hubOrg), '{"n":1}');
    await vi.waitFor(() => expect([a.messages, b.messages]).toEqual([['{"n":1}'], ['{"n":1}']]));

    await offA();
    expect(await redisSubscribers()).toBe(1);
    await offB();
    expect(await redisSubscribers()).toBe(0);
  });

  it('endAll ends every open stream', async () => {
    const a = recordingListener();
    await hub.subscribe(hubOrg, a.listener);

    hub.endAll();

    expect(a.listener.ended).toBe(true);
  });

  it('retries SUBSCRIBE for the next stream after one fails', async () => {
    // A Redis stand-in whose first SUBSCRIBE fails.
    let onMessage: (channel: string, message: string) => void = () => {};
    const redis = {
      on: (_event: string, handler: typeof onMessage) => {
        onMessage = handler;
      },
      subscribe: vi.fn().mockRejectedValueOnce(new Error('Redis down')).mockResolvedValue(1),
      unsubscribe: vi.fn().mockResolvedValue(0),
    };
    const flaky = createOrgEventSubscriber(redis as never);
    const first = recordingListener();
    const second = recordingListener();

    await expect(flaky.subscribe(hubOrg, first.listener)).rejects.toThrow('Redis down');
    await flaky.subscribe(hubOrg, second.listener);
    onMessage(orgChannel(hubOrg), '{"n":2}');

    expect(redis.subscribe).toHaveBeenCalledTimes(2);
    expect(first.messages).toEqual([]);
    expect(second.messages).toEqual(['{"n":2}']);
  });
});
