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

export type StatsRange = '24h' | '7d' | '30d';

/** A number per window; null when there were no checks in it. */
export type WindowStats = Record<StatsRange, number | null>;

export interface SeriesPoint {
  /** Start of the bucket (ISO). */
  bucket: string;
  avgResponseMs: number | null;
  checks: number;
  failures: number;
}

export interface MonitorStats {
  uptime: WindowStats;
  avgResponseMs: WindowStats;
  /** `bucket` is the bucket length as Postgres writes it, e.g. "15 minutes". */
  series: { range: StatsRange; bucket: string; points: SeriesPoint[] };
}

export interface Check {
  /** Missing on checks that arrived as live events. */
  id?: number;
  checkedAt: string;
  ok: boolean;
  statusCode: number | null;
  responseTimeMs: number | null;
  error: string | null;
}

export interface Incident {
  id: string;
  monitorId: string;
  startedAt: string;
  /** null while the incident is open. */
  resolvedAt: string | null;
  cause: string | null;
}

// Cache keys. Everything about one monitor sits under the org's list key, so invalidating
// the list (after a pause, an edit, …) refreshes an open monitor page as well.
export const monitorsQueryKey = (orgId: string) => ['monitors', orgId] as const;
export const monitorQueryKey = (orgId: string, id: string) => ['monitors', orgId, id] as const;
export const monitorPartKey = (orgId: string, id: string, part: 'stats' | 'checks' | 'incidents') =>
  ['monitors', orgId, id, part] as const;

const base = (orgId: string) => `/api/orgs/${orgId}/monitors`;

export const monitorsApi = {
  list: async (client: ApiClient, orgId: string) =>
    (await client.request<{ monitors: MonitorWithStats[] }>(base(orgId))).monitors,

  create: (client: ApiClient, orgId: string, input: MonitorInput) =>
    client.request<{ monitor: Monitor }>(base(orgId), { method: 'POST', body: input }),

  update: (client: ApiClient, orgId: string, id: string, input: MonitorInput) =>
    client.request<{ monitor: Monitor }>(`${base(orgId)}/${id}`, { method: 'PATCH', body: input }),

  get: async (client: ApiClient, orgId: string, id: string) =>
    (await client.request<{ monitor: Monitor }>(`${base(orgId)}/${id}`)).monitor,

  stats: (client: ApiClient, orgId: string, id: string, range: StatsRange) =>
    client.request<MonitorStats>(`${base(orgId)}/${id}/stats?range=${range}`),

  checks: async (client: ApiClient, orgId: string, id: string) =>
    (await client.request<{ checks: Check[] }>(`${base(orgId)}/${id}/checks`)).checks,

  incidents: async (client: ApiClient, orgId: string, id: string) =>
    (await client.request<{ incidents: Incident[] }>(`${base(orgId)}/${id}/incidents`)).incidents,

  remove: (client: ApiClient, orgId: string, id: string) =>
    client.request<void>(`${base(orgId)}/${id}`, { method: 'DELETE' }),

  pause: (client: ApiClient, orgId: string, id: string) =>
    client.request<{ monitor: Monitor }>(`${base(orgId)}/${id}/pause`, { method: 'POST' }),

  resume: (client: ApiClient, orgId: string, id: string) =>
    client.request<{ monitor: Monitor }>(`${base(orgId)}/${id}/resume`, { method: 'POST' }),
};
