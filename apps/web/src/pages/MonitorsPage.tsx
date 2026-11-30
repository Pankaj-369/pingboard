import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../components/Button';
import { ErrorAlert } from '../components/ErrorAlert';
import { Spinner } from '../components/Spinner';
import { useApi } from '../lib/api-context';
import type { Organization } from '../lib/auth-api';
import { toFormErrors } from '../lib/form-errors';
import { monitorsApi, monitorsQueryKey, type Monitor } from '../lib/monitors-api';
import { useCurrentOrg } from '../lib/use-me';
import { DeleteMonitorDialog } from '../monitors/DeleteMonitorDialog';
import { MonitorFormDialog } from '../monitors/MonitorFormDialog';
import { MonitorTable } from '../monitors/MonitorTable';

type OpenDialog =
  { kind: 'add' } | { kind: 'edit'; monitor: Monitor } | { kind: 'delete'; monitor: Monitor };

/**
 * The dashboard. Live status changes arrive through useOrgEvents in the layout.
 *
 * One component whatever the loading state, so the heading is the same element before and
 * after the organisation loads (swapping it would make screen readers and tests lose it).
 */
export function MonitorsPage() {
  const org = useCurrentOrg();
  return (
    <section>
      <Monitors org={org} />
    </section>
  );
}

function Monitors({ org }: { org: Organization | undefined }) {
  const client = useApi();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const orgId = org?.id ?? '';
  const canEdit = org !== undefined && org.role !== 'member';

  const monitors = useQuery({
    queryKey: monitorsQueryKey(orgId),
    queryFn: () => monitorsApi.list(client, orgId),
    enabled: org !== undefined,
  });

  const togglePause = useMutation({
    mutationFn: (monitor: Monitor) =>
      monitor.isPaused
        ? monitorsApi.resume(client, orgId, monitor.id)
        : monitorsApi.pause(client, orgId, monitor.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: monitorsQueryKey(orgId) }),
  });

  const closeDialog = () => setDialog(null);

  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold text-zinc-900">Monitors</h1>
        {canEdit && <Button onClick={() => setDialog({ kind: 'add' })}>Add monitor</Button>}
      </div>

      <div className="mt-6 space-y-4">
        {togglePause.isError && <ErrorAlert message={toFormErrors(togglePause.error).form ?? ''} />}

        {monitors.isPending && (
          <div className="flex justify-center py-12 text-accent-600">
            <Spinner className="size-6" />
          </div>
        )}
        {monitors.isError && <ErrorAlert message={toFormErrors(monitors.error).form ?? ''} />}
        {monitors.data?.length === 0 && (
          <div className="rounded-lg border border-dashed border-zinc-300 bg-white px-6 py-12 text-center">
            <p className="font-medium text-zinc-900">No monitors yet</p>
            <p className="mt-1 text-sm text-zinc-500">
              {canEdit
                ? 'Add a URL and Pingboard starts checking it.'
                : 'An admin of your organisation can add one.'}
            </p>
          </div>
        )}
        {monitors.data && monitors.data.length > 0 && (
          <MonitorTable
            monitors={monitors.data}
            actions={
              canEdit
                ? {
                    onEdit: (monitor) => setDialog({ kind: 'edit', monitor }),
                    onDelete: (monitor) => setDialog({ kind: 'delete', monitor }),
                    onTogglePause: (monitor) => togglePause.mutate(monitor),
                    busyId: togglePause.isPending ? togglePause.variables.id : undefined,
                  }
                : undefined
            }
          />
        )}
      </div>

      {dialog?.kind === 'add' && <MonitorFormDialog orgId={orgId} onClose={closeDialog} />}
      {dialog?.kind === 'edit' && (
        <MonitorFormDialog orgId={orgId} monitor={dialog.monitor} onClose={closeDialog} />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteMonitorDialog orgId={orgId} monitor={dialog.monitor} onClose={closeDialog} />
      )}
    </>
  );
}
