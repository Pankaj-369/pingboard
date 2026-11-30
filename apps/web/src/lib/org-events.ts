// Live updates: the API streams the org's events (see apps/api/src/lib/org-events.ts) and
// we write them straight into the TanStack Query cache. Components re-render from the
// cache as usual; nothing polls.
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useApi } from './api-context';
import { monitorsQueryKey, type MonitorStatus, type MonitorWithStats } from './monitors-api';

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
  | { type: 'incident.opened' | 'incident.resolved'; monitorId: string };

/** Applies one event to the cached data. */
export function applyOrgEvent(queryClient: QueryClient, orgId: string, event: OrgEvent): void {
  // Incidents aren't shown yet; the monitor's new status already came with its check event.
  if (event.type !== 'check') return;

  const key = monitorsQueryKey(orgId);
  const monitors = queryClient.getQueryData<MonitorWithStats[]>(key);
  // Not loaded yet: when it loads, it is fresh anyway.
  if (!monitors) return;

  // A monitor we don't know, e.g. just added in another tab: fetch the list once.
  if (!monitors.some((monitor) => monitor.id === event.monitorId)) {
    void queryClient.invalidateQueries({ queryKey: key });
    return;
  }

  // The 24 h stats aren't recomputed here; they catch up on the next fetch of the list.
  queryClient.setQueryData<MonitorWithStats[]>(
    key,
    monitors.map((monitor) =>
      monitor.id === event.monitorId
        ? { ...monitor, status: event.status, lastCheckedAt: event.check.checkedAt }
        : monitor,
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
