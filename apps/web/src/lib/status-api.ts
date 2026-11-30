// The public status page API (no login needed).
import type { ApiClient } from './api-client';
import type { MonitorStatus } from './monitors-api';

export type OverallStatus = 'operational' | 'partial_outage' | 'major_outage';

export interface PublicStatusPage {
  organization: { name: string };
  overall: OverallStatus;
  monitors: {
    name: string;
    status: MonitorStatus;
    /** Over the 90 days; null without any checks. */
    uptime: number | null;
    /** Oldest first, one per UTC day; `uptime: null` = no data that day. */
    days: { date: string; uptime: number | null }[];
  }[];
  incidents: { monitorName: string; startedAt: string; resolvedAt: string | null }[];
  generatedAt: string;
}

export const statusPageQueryKey = (slug: string) => ['status-page', slug] as const;

export const statusApi = {
  page: (client: ApiClient, slug: string) =>
    client.request<PublicStatusPage>(`/api/public/status/${encodeURIComponent(slug)}`),
};
