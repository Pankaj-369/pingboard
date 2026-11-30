import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ChannelFormDialog } from '../alerts/ChannelFormDialog';
import { ChannelList } from '../alerts/ChannelList';
import { DeliveryTable } from '../alerts/DeliveryTable';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ErrorAlert } from '../components/ErrorAlert';
import { Spinner } from '../components/Spinner';
import {
  alertsApi,
  channelsQueryKey,
  deliveriesQueryKey,
  type AlertChannel,
} from '../lib/alerts-api';
import { useApi } from '../lib/api-context';
import { toFormErrors } from '../lib/form-errors';
import { useCurrentOrg } from '../lib/use-me';

type OpenDialog = { kind: 'add' } | { kind: 'delete'; channel: AlertChannel };

/** Where alerts go (channels) and what was sent (recent deliveries). */
export function AlertsPage() {
  const org = useCurrentOrg();
  const client = useApi();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const orgId = org?.id ?? '';
  const enabled = org !== undefined;
  const canEdit = org !== undefined && org.role !== 'member';

  const channels = useQuery({
    queryKey: channelsQueryKey(orgId),
    queryFn: () => alertsApi.channels(client, orgId),
    enabled,
  });
  const deliveries = useQuery({
    queryKey: deliveriesQueryKey(orgId),
    queryFn: () => alertsApi.deliveries(client, orgId),
    enabled,
  });

  return (
    <section className="space-y-8">
      <div>
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold text-zinc-900">Alerts</h1>
          {canEdit && <Button onClick={() => setDialog({ kind: 'add' })}>Add channel</Button>}
        </div>
        <p className="mt-1 text-sm text-zinc-500">
          Enabled channels are notified when an incident opens and when it resolves.
        </p>
      </div>

      <div className="space-y-3">
        <h2 className="font-medium text-zinc-900">Channels</h2>
        {channels.isPending && <Loading />}
        {channels.isError && <ErrorAlert message={toFormErrors(channels.error).form ?? ''} />}
        {channels.data?.length === 0 && (
          <p className="rounded-lg border border-dashed border-zinc-300 bg-white px-4 py-6 text-sm text-zinc-500">
            {canEdit
              ? 'No channels yet. Add a webhook or an email address to get alerted.'
              : 'No channels yet. An admin of your organisation can add one.'}
          </p>
        )}
        {channels.data && channels.data.length > 0 && (
          <ChannelList
            orgId={orgId}
            channels={channels.data}
            onDelete={canEdit ? (channel) => setDialog({ kind: 'delete', channel }) : undefined}
          />
        )}
      </div>

      <div className="space-y-3">
        <h2 className="font-medium text-zinc-900">Recent deliveries</h2>
        {deliveries.isPending && <Loading />}
        {deliveries.isError && <ErrorAlert message={toFormErrors(deliveries.error).form ?? ''} />}
        {deliveries.data && <DeliveryTable deliveries={deliveries.data} />}
      </div>

      {dialog?.kind === 'add' && (
        <ChannelFormDialog orgId={orgId} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title="Delete channel?"
          confirmLabel="Delete"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await alertsApi.remove(client, orgId, dialog.channel.id);
            // Its past deliveries are deleted with it.
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: channelsQueryKey(orgId) }),
              queryClient.invalidateQueries({ queryKey: deliveriesQueryKey(orgId) }),
            ]);
          }}
        >
          <p>
            <span className="font-medium text-zinc-900">{dialog.channel.name}</span> will no longer
            receive alerts, and its delivery history will be deleted.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}

function Loading() {
  return (
    <div className="flex justify-center py-6 text-accent-600">
      <Spinner className="size-5" />
    </div>
  );
}
