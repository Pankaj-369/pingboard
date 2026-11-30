import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '../components/Button';
import { alertsApi, channelsQueryKey, type AlertChannel } from '../lib/alerts-api';
import { useApi } from '../lib/api-context';
import { toFormErrors } from '../lib/form-errors';

interface ChannelListProps {
  orgId: string;
  channels: AlertChannel[];
  /** Omitted for members, who can only look. */
  onDelete?: (channel: AlertChannel) => void;
}

export function ChannelList({ orgId, channels, onDelete }: ChannelListProps) {
  return (
    <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 bg-white">
      {channels.map((channel) => (
        <ChannelRow
          key={channel.id}
          orgId={orgId}
          channel={channel}
          onDelete={onDelete && (() => onDelete(channel))}
        />
      ))}
    </ul>
  );
}

function ChannelRow({
  orgId,
  channel,
  onDelete,
}: {
  orgId: string;
  channel: AlertChannel;
  onDelete?: () => void;
}) {
  const client = useApi();
  const queryClient = useQueryClient();
  const canEdit = onDelete !== undefined;

  const toggle = useMutation({
    mutationFn: (enabled: boolean) => alertsApi.setEnabled(client, orgId, channel.id, enabled),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: channelsQueryKey(orgId) }),
  });
  const test = useMutation({ mutationFn: () => alertsApi.sendTest(client, orgId, channel.id) });

  // The webhook URL arrives cut down to its origin by the API (the full URL is a secret).
  const target = channel.type === 'webhook' ? channel.config.url : channel.config.to;

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-medium text-zinc-900">
          {channel.name}
          <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs font-medium text-zinc-600">
            {channel.type === 'webhook' ? 'Webhook' : 'Email'}
          </span>
        </p>
        <p className="truncate text-sm text-zinc-500">{target}</p>
        {(test.isSuccess || test.isError) && (
          <p
            role="status"
            className={`mt-1 text-sm ${test.isSuccess ? 'text-emerald-700' : 'text-red-700'}`}
          >
            {test.isSuccess ? 'Test notification sent.' : toFormErrors(test.error).form}
          </p>
        )}
        {toggle.isError && (
          <p role="status" className="mt-1 text-sm text-red-700">
            {toFormErrors(toggle.error).form}
          </p>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm text-zinc-700">
        <input
          type="checkbox"
          role="switch"
          checked={toggle.isPending ? toggle.variables : channel.enabled}
          disabled={!canEdit || toggle.isPending}
          onChange={(event) => toggle.mutate(event.currentTarget.checked)}
          aria-label={`Enable ${channel.name}`}
          className="size-4 accent-accent-600"
        />
        Enabled
      </label>

      {canEdit && (
        <div className="flex gap-1">
          <Button
            variant="ghost"
            loading={test.isPending}
            aria-label={`Send a test to ${channel.name}`}
            onClick={() => test.mutate()}
          >
            Send test
          </Button>
          <Button
            variant="ghost"
            aria-label={`Delete ${channel.name}`}
            className="text-red-600 hover:bg-red-50 hover:text-red-700"
            onClick={onDelete}
          >
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}
