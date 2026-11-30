import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '../components/Button';
import { ErrorAlert } from '../components/ErrorAlert';
import { TextField } from '../components/TextField';
import { ApiError } from '../lib/api-client';
import { useApi } from '../lib/api-context';
import type { Organization } from '../lib/auth-api';
import { readText } from '../lib/form-data';
import { toFormErrors } from '../lib/form-errors';
import { useCurrentOrg } from '../lib/use-me';

/** Organisation settings: its name (owner only) and the status page address (owner/admin). */
export function SettingsPage() {
  const org = useCurrentOrg();

  return (
    <section className="max-w-2xl space-y-8">
      <h1 className="text-2xl font-semibold text-zinc-900">Settings</h1>
      {org && (
        <>
          <OrganizationName org={org} />
          <StatusPage org={org} />
        </>
      )}
    </section>
  );
}

function OrganizationName({ org }: { org: Organization }) {
  const client = useApi();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (name: string) =>
      client.request(`/api/orgs/${org.id}`, { method: 'PATCH', body: { name } }),
    // The name is shown from /me (sidebar, this form), so reload that.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me'] }),
  });
  const errors = mutation.isError ? toFormErrors(mutation.error) : { fields: {} };
  const isOwner = org.role === 'owner';

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    mutation.mutate(readText(new FormData(event.currentTarget), 'name'));
  };

  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-6">
      <h2 className="font-medium text-zinc-900">Organisation</h2>
      {isOwner ? (
        <form onSubmit={onSubmit} className="mt-4 space-y-4">
          {errors.form && <ErrorAlert message={errors.form} />}
          <TextField
            label="Name"
            name="name"
            required
            defaultValue={org.name}
            error={errors.fields.name}
          />
          <div className="flex items-center gap-3">
            <Button type="submit" loading={mutation.isPending}>
              Save
            </Button>
            {mutation.isSuccess && (
              <p role="status" className="text-sm text-emerald-700">
                Saved.
              </p>
            )}
          </div>
        </form>
      ) : (
        <div className="mt-4 text-sm">
          <p className="font-medium text-zinc-900">{org.name}</p>
          <p className="mt-1 text-zinc-500">Only the owner can change organisation settings.</p>
        </div>
      )}
    </div>
  );
}

const statusUrl = (slug: string) => `${window.location.origin}/status/${slug}`;

function StatusPage({ org }: { org: Organization }) {
  const canEdit = org.role !== 'member';
  const url = statusUrl(org.slug);

  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-6">
      <h2 className="font-medium text-zinc-900">Public status page</h2>
      <p className="mt-1 text-sm text-zinc-500">
        Shows the monitors marked "Show on the public status page", to anyone with the link.
      </p>
      <p className="mt-4 text-sm">
        <span className="text-zinc-500">Live at </span>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="font-medium break-all text-accent-600 hover:underline"
        >
          {url}
        </a>
      </p>
      {canEdit ? (
        <SlugForm org={org} />
      ) : (
        <p className="mt-3 text-xs text-zinc-500">An owner or admin can change this address.</p>
      )}
    </div>
  );
}

function SlugForm({ org }: { org: Organization }) {
  const client = useApi();
  const queryClient = useQueryClient();
  const [slug, setSlug] = useState(org.slug);
  const mutation = useMutation({
    mutationFn: (next: string) =>
      client.request(`/api/orgs/${org.id}`, { method: 'PATCH', body: { slug: next } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me'] }),
  });

  let errors = mutation.isError ? toFormErrors(mutation.error) : { fields: {} };
  // "Already taken" is about the field, so show it there rather than above the form.
  if (mutation.error instanceof ApiError && mutation.error.code === 'SLUG_TAKEN') {
    errors = { fields: { slug: mutation.error.message } };
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    mutation.mutate(slug.trim());
  };

  return (
    <form onSubmit={onSubmit} className="mt-4 space-y-4">
      {errors.form && <ErrorAlert message={errors.form} />}
      <TextField
        label="Address (slug)"
        name="slug"
        required
        value={slug}
        onChange={(event) => setSlug(event.currentTarget.value)}
        autoCapitalize="none"
        spellCheck={false}
        className="font-mono"
        error={errors.fields.slug}
        hint={`${statusUrl(slug.trim() || '…')} · lowercase letters, digits and hyphens, 3–40 characters`}
      />
      <div className="flex items-center gap-3">
        <Button type="submit" loading={mutation.isPending} disabled={slug.trim() === org.slug}>
          Change address
        </Button>
        {mutation.isSuccess && (
          <p role="status" className="text-sm text-emerald-700">
            Saved. The old address no longer works.
          </p>
        )}
      </div>
      <p className="text-xs text-zinc-500">
        Changing it breaks links you have already shared. Renaming the organisation does not.
      </p>
    </form>
  );
}
