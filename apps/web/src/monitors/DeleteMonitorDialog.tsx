import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '../components/Button';
import { ErrorAlert } from '../components/ErrorAlert';
import { Modal } from '../components/Modal';
import { useApi } from '../lib/api-context';
import { toFormErrors } from '../lib/form-errors';
import { monitorsApi, monitorsQueryKey, type Monitor } from '../lib/monitors-api';

interface DeleteMonitorDialogProps {
  orgId: string;
  monitor: Monitor;
  onClose: () => void;
}

/** Asks before deleting: the monitor's checks and incidents go with it. */
export function DeleteMonitorDialog({ orgId, monitor, onClose }: DeleteMonitorDialogProps) {
  const client = useApi();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => monitorsApi.remove(client, orgId, monitor.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: monitorsQueryKey(orgId) });
      onClose();
    },
  });

  return (
    <Modal title="Delete monitor?" onClose={onClose}>
      <div className="space-y-4">
        {mutation.isError && <ErrorAlert message={toFormErrors(mutation.error).form ?? ''} />}
        <p className="text-sm text-zinc-600">
          <span className="font-medium text-zinc-900">{monitor.name}</span> will stop being checked,
          and its check history and incidents will be deleted. This can't be undone.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={mutation.isPending} onClick={() => mutation.mutate()}>
            Delete
          </Button>
        </div>
      </div>
    </Modal>
  );
}
