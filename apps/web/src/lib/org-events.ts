// Live updates: the API streams the org's events (see apps/api/src/lib/org-events.ts) and
// we write them straight into the TanStack Query cache. Components re-render from the
// cache as usual; nothing polls.
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useApi } from './api-context';
import {
  monitorsQueryKey,
  type Monitor,
  type MonitorStatus,
  type MonitorWithStats,
} from './monitors-api';

/** Dates arrive as ISO strings. */
export type OrgEvent =
  | {
      type: 'check';
      monitorId: string;
      status: MonitorStatus;
      check: {
        checkedAt: string;
        ok: boolean;
        statusCode: number | null;
        responseTimeMs: number | null;
        error: string | null;
      };
    }
  // One member per type, so `event.type === …` checks can narrow them away.
  | { type: 'incident.opened'; monitorId: string }
  | { type: 'incident.resolved'; monitorId: string }
  // Someone changed a monitor (another tab, another member).
  | {
      type: 'monitor.created' | 'monitor.updated' | 'monitor.paused' | 'monitor.resumed';
      monitorId: string;
      monitor: Monitor;
    }
  | { type: 'monitor.deleted'; monitorId: string };

/** Applies one event to the cached data. */
export function applyOrgEvent(queryClient: QueryClient, orgId: string, event: OrgEvent): void {
  // Incidents aren't shown yet; the monitor's new status already came with its check event.
  if (event.type === 'incident.opened' || event.type === 'incident.resolved') return;

  const key = monitorsQueryKey(orgId);
  const monitors = queryClient.getQueryData<MonitorWithStats[]>(key);
  // Not loaded yet: when it loads, it is fresh anyway.
  if (!monitors) return;
  const set = (next: MonitorWithStats[]) => queryClient.setQueryData(key, next);
  const known = monitors.some((monitor) => monitor.id === event.monitorId);

  if (event.type === 'monitor.deleted') {
    set(monitors.filter((monitor) => monitor.id !== event.monitorId));
    return;
  }
  if (event.type === 'monitor.created') {
    // The tab that created it may already have it from its own refetch.
    if (!known) set([...monitors, { ...event.monitor, uptime24h: null, avgResponseMs24h: null }]);
    return;
  }

  // An update for a monitor we don't have (we missed its creation): fetch the list once.
  if (!known) {
    void queryClient.invalidateQueries({ queryKey: key });
    return;
  }

  // The 24 h stats aren't recomputed here; they catch up on the next fetch of the list.
  const patch: Partial<MonitorWithStats> =
    event.type === 'check'
      ? { status: event.status, lastCheckedAt: event.check.checkedAt }
      : event.monitor;
  set(
    monitors.map((monitor) =>
      monitor.id === event.monitorId ? { ...monitor, ...patch } : monitor,
    ),
  );
}

/** Keeps the org's cached data live while mounted. */
export function useOrgEvents(orgId: string | undefined): void {
  const client = useApi();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!orgId) return;
    return client.streamEvents(`/api/orgs/${orgId}/events`, {
      onEvent: (event) => applyOrgEvent(queryClient, orgId, event as OrgEvent),
      // Events sent while we were disconnected are gone (pub/sub keeps nothing): refetch.
      onReconnect: () => void queryClient.invalidateQueries({ queryKey: monitorsQueryKey(orgId) }),
    });
  }, [client, queryClient, orgId]);
}
