// Typed wrappers for /api/orgs/:orgId/monitors.
import type { ApiClient } from './api-client';

export type MonitorStatus = 'pending' | 'up' | 'down' | 'paused';

export interface Monitor {
  id: string;
  orgId: string;
  name: string;
  url: string;
  method: 'GET' | 'HEAD';
  intervalSeconds: number;
  timeoutMs: number;
  /** null = any 2xx or 3xx response counts as up. */
  expectedStatus: number | null;
  failureThreshold: number;
  isPaused: boolean;
  isPublic: boolean;
  status: MonitorStatus;
  lastCheckedAt: string | null;
}

/** As the list returns them: with the last 24 hours. Null until there are checks. */
export interface MonitorWithStats extends Monitor {
  uptime24h: number | null;
  avgResponseMs24h: number | null;
}

/** What the add/edit form sends. */
export type MonitorInput = Pick<
  Monitor,
  | 'name'
  | 'url'
  | 'method'
  | 'intervalSeconds'
  | 'timeoutMs'
  | 'expectedStatus'
  | 'failureThreshold'
  | 'isPublic'
>;

/** The cache key of an org's monitor list, shared by the page and the live updates. */
export const monitorsQueryKey = (orgId: string) => ['monitors', orgId] as const;

const base = (orgId: string) => `/api/orgs/${orgId}/monitors`;

export const monitorsApi = {
  list: async (client: ApiClient, orgId: string) =>
    (await client.request<{ monitors: MonitorWithStats[] }>(base(orgId))).monitors,

  create: (client: ApiClient, orgId: string, input: MonitorInput) =>
    client.request<{ monitor: Monitor }>(base(orgId), { method: 'POST', body: input }),

  update: (client: ApiClient, orgId: string, id: string, input: MonitorInput) =>
    client.request<{ monitor: Monitor }>(`${base(orgId)}/${id}`, { method: 'PATCH', body: input }),

  remove: (client: ApiClient, orgId: string, id: string) =>
    client.request<void>(`${base(orgId)}/${id}`, { method: 'DELETE' }),

  pause: (client: ApiClient, orgId: string, id: string) =>
    client.request<{ monitor: Monitor }>(`${base(orgId)}/${id}/pause`, { method: 'POST' }),

  resume: (client: ApiClient, orgId: string, id: string) =>
    client.request<{ monitor: Monitor }>(`${base(orgId)}/${id}/resume`, { method: 'POST' }),
};
