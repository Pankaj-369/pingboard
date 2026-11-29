// Live events for an organisation's dashboard. The worker publishes them on the Redis
// channel `org:<orgId>`; the API will subscribe and stream them to browsers over SSE.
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
