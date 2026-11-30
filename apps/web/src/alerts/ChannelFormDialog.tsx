import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '../components/Button';
import { ErrorAlert } from '../components/ErrorAlert';
import { Modal } from '../components/Modal';
import { TextField } from '../components/TextField';
import { alertsApi, channelsQueryKey, type NewAlertChannel } from '../lib/alerts-api';
import { useApi } from '../lib/api-context';
import { readText } from '../lib/form-data';
import { toFormErrors } from '../lib/form-errors';

type ChannelType = NewAlertChannel['type'];

interface ChannelFormDialogProps {
  orgId: string;
  onClose: () => void;
}

/**
 * Adds a webhook or email channel. A new webhook comes back with its signing secret, which
 * the API never shows again, so the dialog then switches to showing it once.
 */
export function ChannelFormDialog({ orgId, onClose }: ChannelFormDialogProps) {
  const client = useApi();
  const queryClient = useQueryClient();
  const [type, setType] = useState<ChannelType>('webhook');
  const mutation = useMutation({
    mutationFn: (input: NewAlertChannel) => alertsApi.create(client, orgId, input),
    onSuccess: async ({ secret }) => {
      await queryClient.invalidateQueries({ queryKey: channelsQueryKey(orgId) });
      if (!secret) onClose();
    },
  });
  const errors = mutation.isError ? toFormErrors(mutation.error) : { fields: {} };

  if (mutation.data?.secret) {
    return <SecretDialog secret={mutation.data.secret} onClose={onClose} />;
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = readText(form, 'name');
    mutation.mutate(
      type === 'webhook'
        ? { type, name, url: readText(form, 'url') }
        : { type, name, to: readText(form, 'to') },
    );
  };

  return (
    <Modal title="Add alert channel" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        {errors.form && <ErrorAlert message={errors.form} />}
        <fieldset>
          <legend className="mb-1 block text-sm font-medium text-zinc-800">Type</legend>
          <div className="flex gap-4">
            {(['webhook', 'email'] as const).map((option) => (
              <label key={option} className="flex items-center gap-2 text-sm text-zinc-800">
                <input
                  type="radio"
                  name="type"
                  value={option}
                  checked={type === option}
                  onChange={() => setType(option)}
                  className="accent-accent-600"
                />
                {option === 'webhook' ? 'Webhook' : 'Email'}
              </label>
            ))}
          </div>
        </fieldset>
        <TextField
          label="Name"
          name="name"
          required
          autoFocus
          placeholder={type === 'webhook' ? 'Ops Slack' : 'On-call inbox'}
          error={errors.fields.name}
        />
        {type === 'webhook' ? (
          <TextField
            key="url"
            label="Webhook URL"
            name="url"
            type="url"
            required
            placeholder="https://hooks.example.com/…"
            hint="We POST signed JSON here when an incident opens or resolves."
            error={errors.fields.url}
          />
        ) : (
          <TextField
            key="to"
            label="Email address"
            name="to"
            type="email"
            required
            error={errors.fields.to}
          />
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={mutation.isPending}>
            Add channel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function SecretDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
  return (
    <Modal title="Webhook signing secret" onClose={onClose}>
      <div className="space-y-4 text-sm text-zinc-600">
        <p>
          Every webhook request carries an <code>X-Pingboard-Signature</code> header, an HMAC-SHA256
          of the body made with this secret. Store it in the receiving service to verify requests
          really come from Pingboard.
        </p>
        <TextField
          label="Secret"
          readOnly
          value={secret}
          onFocus={(event) => event.currentTarget.select()}
          className="font-mono"
        />
        <p className="font-medium text-zinc-800">Copy it now: it won't be shown again.</p>
        <div className="flex justify-end">
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    </Modal>
  );
}
