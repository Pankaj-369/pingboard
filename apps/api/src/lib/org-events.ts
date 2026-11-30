// Live events for an organisation's dashboard. The worker publishes them on the Redis
// channel `org:<orgId>`; the API subscribes and streams them to browsers over SSE.
// Pub/sub is fire-and-forget: a listener that isn't connected simply misses the event,
// which is fine because the database stays the source of truth (a page reload catches up).
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { MonitorStatus } from '../worker/incident-state.js';

export const orgChannel = (orgId: string) => `org:${orgId}`;

export interface IncidentPayload {
  id: string;
  monitorId: string;
  startedAt: Date;
  resolvedAt: Date | null;
  cause: string | null;
}

/** Dates travel as ISO strings (JSON.stringify calls Date#toJSON). */
export type OrgEvent =
  | {
      type: 'check';
      monitorId: string;
      /** The monitor's status after this check. */
      status: MonitorStatus;
      check: {
        checkedAt: Date;
        ok: boolean;
        statusCode: number | null;
        responseTimeMs: number | null;
        error: string | null;
      };
    }
  | { type: 'incident.opened'; monitorId: string; incident: IncidentPayload }
  | { type: 'incident.resolved'; monitorId: string; incident: IncidentPayload };

export interface OrgEventPublisher {
  /** Never throws: live updates are a nice-to-have and must not fail a stored check. */
  publish(orgId: string, events: OrgEvent[]): Promise<void>;
}

export function createOrgEventPublisher(redis: Redis, log: Logger): OrgEventPublisher {
  return {
    async publish(orgId, events) {
      for (const event of events) {
        try {
          await redis.publish(orgChannel(orgId), JSON.stringify(event));
        } catch (error) {
          log.warn({ err: error, orgId, type: event.type }, 'Could not publish org event');
        }
      }
    },
  };
}

/** One open SSE stream, as the subscriber sees it. */
export interface OrgEventListener {
  /** Called with each event as the JSON string the worker published. */
  send(message: string): void;
  /** Ends the stream, e.g. when the API shuts down. */
  end(): void;
}

export interface OrgEventSubscriber {
  /** Starts delivering the org's events to `listener`; resolves to the unsubscribe function. */
  subscribe(orgId: string, listener: OrgEventListener): Promise<() => Promise<void>>;
  /** Ends every open stream. SSE responses never finish on their own, so shutdown needs this. */
  endAll(): void;
  /** Closes the Redis connection. */
  close(): Promise<void>;
}

/**
 * Fans Redis pub/sub out to SSE streams. Every dashboard tab of this API process shares
 * ONE Redis connection (instead of one each), and the process is subscribed to an org's
 * channel only while at least one of that org's streams is open.
 *
 * `redis` must be a connection of its own: in subscribe mode it can't run other commands.
 * ioredis re-subscribes by itself after a reconnect.
 */
export function createOrgEventSubscriber(redis: Redis): OrgEventSubscriber {
  const listenersByChannel = new Map<string, Set<OrgEventListener>>();

  redis.on('message', (channel: string, message: string) => {
    listenersByChannel.get(channel)?.forEach((listener) => listener.send(message));
  });

  return {
    async subscribe(orgId, listener) {
      const channel = orgChannel(orgId);
      let listeners = listenersByChannel.get(channel);
      if (!listeners) {
        listeners = new Set();
        listenersByChannel.set(channel, listeners);
        await redis.subscribe(channel);
      }
      listeners.add(listener);

      return async () => {
        listeners.delete(listener);
        // The last stream for this org closed. (After endAll the map is already empty.)
        if (listeners.size === 0 && listenersByChannel.get(channel) === listeners) {
          listenersByChannel.delete(channel);
          await redis.unsubscribe(channel);
        }
      };
    },

    endAll() {
      const all = [...listenersByChannel.values()].flatMap((listeners) => [...listeners]);
      listenersByChannel.clear();
      all.forEach((listener) => listener.end());
    },

    async close() {
      await redis.quit();
    },
  };
}
