// Typed wrappers for /api/orgs/:orgId/alert-channels and /alert-deliveries.
import type { ApiClient } from './api-client';

/** As the API returns it: a webhook URL is cut to its origin, the secret never included. */
export type AlertChannel = {
  id: string;
  orgId: string;
  name: string;
  enabled: boolean;
  createdAt: string;
} & ({ type: 'webhook'; config: { url: string } } | { type: 'email'; config: { to: string } });

export type NewAlertChannel =
  { type: 'webhook'; name: string; url: string } | { type: 'email'; name: string; to: string };

export interface Delivery {
  id: string;
  event: 'opened' | 'resolved';
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  channelId: string;
  channelName: string;
  channelType: AlertChannel['type'];
  monitorId: string;
  monitorName: string;
}

export const channelsQueryKey = (orgId: string) => ['alert-channels', orgId] as const;
export const deliveriesQueryKey = (orgId: string) => ['alert-deliveries', orgId] as const;

const base = (orgId: string) => `/api/orgs/${orgId}/alert-channels`;

export const alertsApi = {
  channels: async (client: ApiClient, orgId: string) =>
    (await client.request<{ channels: AlertChannel[] }>(base(orgId))).channels,

  /** For a webhook, the response also has its signing secret: the only time it is shown. */
  create: (client: ApiClient, orgId: string, input: NewAlertChannel) =>
    client.request<{ channel: AlertChannel; secret?: string }>(base(orgId), {
      method: 'POST',
      body: input,
    }),

  setEnabled: (client: ApiClient, orgId: string, id: string, enabled: boolean) =>
    client.request<{ channel: AlertChannel }>(`${base(orgId)}/${id}`, {
      method: 'PATCH',
      body: { enabled },
    }),

  remove: (client: ApiClient, orgId: string, id: string) =>
    client.request<void>(`${base(orgId)}/${id}`, { method: 'DELETE' }),

  sendTest: (client: ApiClient, orgId: string, id: string) =>
    client.request<{ delivered: true }>(`${base(orgId)}/${id}/test`, { method: 'POST' }),

  deliveries: async (client: ApiClient, orgId: string) =>
    (await client.request<{ deliveries: Delivery[] }>(`/api/orgs/${orgId}/alert-deliveries`))
      .deliveries,
};
