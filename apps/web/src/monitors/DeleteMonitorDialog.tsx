import { useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useApi } from '../lib/api-context';
import { monitorsApi, monitorsQueryKey, type Monitor } from '../lib/monitors-api';

interface DeleteMonitorDialogProps {
  orgId: string;
  monitor: Monitor;
  onClose: () => void;
  /** Runs after the delete, e.g. to leave the monitor's own page. */
  onDeleted?: () => void;
}

/** Asks before deleting: the monitor's checks and incidents go with it. */
export function DeleteMonitorDialog({
  orgId,
  monitor,
  onClose,
  onDeleted,
}: DeleteMonitorDialogProps) {
  const client = useApi();
  const queryClient = useQueryClient();

  return (
    <ConfirmDialog
      title="Delete monitor?"
      confirmLabel="Delete"
      onClose={onClose}
      onConfirm={async () => {
        await monitorsApi.remove(client, orgId, monitor.id);
        onDeleted?.();
        await queryClient.invalidateQueries({ queryKey: monitorsQueryKey(orgId) });
      }}
    >
      <p>
        <span className="font-medium text-zinc-900">{monitor.name}</span> will stop being checked,
        and its check history and incidents will be deleted. This can't be undone.
      </p>
    </ConfirmDialog>
  );
}
