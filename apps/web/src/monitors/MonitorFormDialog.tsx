import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { Button } from '../components/Button';
import { ErrorAlert } from '../components/ErrorAlert';
import { Modal } from '../components/Modal';
import { TextField } from '../components/TextField';
import { useApi } from '../lib/api-context';
import { readText } from '../lib/form-data';
import { toFormErrors } from '../lib/form-errors';
import {
  monitorsApi,
  monitorsQueryKey,
  type Monitor,
  type MonitorInput,
} from '../lib/monitors-api';

/** The API's defaults for a new monitor. */
const NEW_MONITOR: MonitorInput = {
  name: '',
  url: '',
  method: 'GET',
  intervalSeconds: 60,
  timeoutMs: 10_000,
  expectedStatus: null,
  failureThreshold: 3,
  isPublic: false,
};

/**
 * Reads the form. Numbers are parsed but not checked: the API validates everything and
 * its messages are shown next to the fields.
 */
function readInput(form: FormData): MonitorInput {
  const expectedStatus = readText(form, 'expectedStatus').trim();
  return {
    name: readText(form, 'name'),
    url: readText(form, 'url'),
    method: readText(form, 'method') === 'HEAD' ? 'HEAD' : 'GET',
    intervalSeconds: Number(readText(form, 'intervalSeconds')),
    timeoutMs: Number(readText(form, 'timeoutMs')),
    expectedStatus: expectedStatus === '' ? null : Number(expectedStatus),
    failureThreshold: Number(readText(form, 'failureThreshold')),
    isPublic: form.get('isPublic') === 'on',
  };
}

interface MonitorFormDialogProps {
  orgId: string;
  /** The monitor to edit; omitted to add a new one. */
  monitor?: Monitor;
  onClose: () => void;
}

export function MonitorFormDialog({ orgId, monitor, onClose }: MonitorFormDialogProps) {
  const client = useApi();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (input: MonitorInput) =>
      monitor
        ? monitorsApi.update(client, orgId, monitor.id, input)
        : monitorsApi.create(client, orgId, input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: monitorsQueryKey(orgId) });
      onClose();
    },
  });
  const errors = mutation.isError ? toFormErrors(mutation.error) : { fields: {} };
  const initial = monitor ?? NEW_MONITOR;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    mutation.mutate(readInput(new FormData(event.currentTarget)));
  };

  return (
    <Modal title={monitor ? 'Edit monitor' : 'Add monitor'} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        {errors.form && <ErrorAlert message={errors.form} />}
        <TextField
          label="Name"
          name="name"
          required
          autoFocus
          defaultValue={initial.name}
          error={errors.fields.name}
        />
        <TextField
          label="URL"
          name="url"
          type="url"
          required
          placeholder="https://example.com/health"
          defaultValue={initial.url}
          error={errors.fields.url}
        />
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="monitor-method"
              className="mb-1 block text-sm font-medium text-zinc-800"
            >
              Method
            </label>
            <select
              id="monitor-method"
              name="method"
              defaultValue={initial.method}
              className="block w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-xs focus:outline-2 focus:outline-offset-[-1px] focus:outline-accent-500"
            >
              <option value="GET">GET</option>
              <option value="HEAD">HEAD</option>
            </select>
          </div>
          <TextField
            label="Expected status"
            name="expectedStatus"
            type="number"
            hint="Empty: any 2xx or 3xx"
            defaultValue={initial.expectedStatus ?? ''}
            error={errors.fields.expectedStatus}
          />
          <TextField
            label="Check every (seconds)"
            name="intervalSeconds"
            type="number"
            required
            defaultValue={initial.intervalSeconds}
            error={errors.fields.intervalSeconds}
          />
          <TextField
            label="Timeout (ms)"
            name="timeoutMs"
            type="number"
            required
            defaultValue={initial.timeoutMs}
            error={errors.fields.timeoutMs}
          />
          <TextField
            label="Failures before an incident"
            name="failureThreshold"
            type="number"
            required
            defaultValue={initial.failureThreshold}
            error={errors.fields.failureThreshold}
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-zinc-800">
          <input
            type="checkbox"
            name="isPublic"
            defaultChecked={initial.isPublic}
            className="size-4 rounded border-zinc-300 accent-accent-600"
          />
          Show on the public status page
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={mutation.isPending}>
            {monitor ? 'Save changes' : 'Add monitor'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
