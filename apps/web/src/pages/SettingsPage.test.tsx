// The settings page: renaming the organisation (owner only) and the status page address
// (owner and admin).
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiError, createFakeApi, json, me, renderApp, session } from '../test/render-app';

function settingsApi(role = 'owner') {
  let name = 'Analytical Engines';
  let slug = 'analytical-engines';
  const profile = () => {
    const value = me();
    value.organizations[0]!.role = role;
    value.organizations[0]!.name = name;
    value.organizations[0]!.slug = slug;
    return value;
  };
  return createFakeApi({
    'POST /api/auth/refresh': () => json(200, session()),
    'GET /api/auth/me': () => json(200, profile()),
    'PATCH /api/orgs/o1': (body) => {
      const patch = body as { name?: string; slug?: string };
      name = patch.name ?? name;
      slug = patch.slug ?? slug;
      return json(200, { organization: { id: 'o1', name, slug } });
    },
  });
}

describe('settings page', () => {
  it('lets the owner rename the organisation and updates the sidebar', async () => {
    const api = settingsApi();
    const { user } = renderApp('/settings', api);

    const input = await screen.findByLabelText('Name');
    await user.clear(input);
    await user.type(input, 'Difference Engines');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(api.requests.find((r) => r.route === 'PATCH /api/orgs/o1')?.body).toEqual({
      name: 'Difference Engines',
    });
    // The sidebar shows the org from /me, which is reloaded.
    await waitFor(() =>
      expect(screen.getByRole('complementary')).toHaveTextContent('Difference Engines'),
    );
  });

  it('shows a validation error next to the field', async () => {
    const api = settingsApi();
    api.handlers['PATCH /api/orgs/o1'] = () =>
      apiError(400, 'VALIDATION_ERROR', 'Invalid request', [
        { path: ['name'], message: 'too big: expected string to have <=100 characters' },
      ]);
    const { user } = renderApp('/settings', api);

    await user.click(await screen.findByRole('button', { name: 'Save' }));

    expect(await screen.findByLabelText('Name')).toHaveAccessibleDescription(
      'Too big: expected string to have <=100 characters',
    );
  });

  it('shows other members the name without a form', async () => {
    renderApp('/settings', settingsApi('admin'));

    expect(
      await screen.findByText('Only the owner can change organisation settings.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('shows members the live link without the address form', async () => {
    renderApp('/settings', settingsApi('member'));

    const link = `${window.location.origin}/status/analytical-engines`;
    expect(await screen.findByRole('link', { name: link })).toHaveAttribute('href', link);
    expect(screen.getByText('An owner or admin can change this address.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Address (slug)')).not.toBeInTheDocument();
  });

  it('lets an admin change the address, previewing the new link while typing', async () => {
    const api = settingsApi('admin');
    const { user } = renderApp('/settings', api);

    const input = await screen.findByLabelText('Address (slug)');
    expect(screen.getByRole('button', { name: 'Change address' })).toBeDisabled();
    await user.clear(input);
    await user.type(input, 'engines-status');
    expect(input).toHaveAccessibleDescription(
      expect.stringContaining(`${window.location.origin}/status/engines-status`) as string,
    );
    await user.click(screen.getByRole('button', { name: 'Change address' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Saved');
    expect(api.requests.find((r) => r.route === 'PATCH /api/orgs/o1')?.body).toEqual({
      slug: 'engines-status',
    });
    const link = `${window.location.origin}/status/engines-status`;
    expect(await screen.findByRole('link', { name: link })).toBeInTheDocument();
  });

  it('shows "already taken" next to the address field', async () => {
    const api = settingsApi('owner');
    api.handlers['PATCH /api/orgs/o1'] = () =>
      apiError(409, 'SLUG_TAKEN', 'This address is already used by another organisation');
    const { user } = renderApp('/settings', api);

    const input = await screen.findByLabelText('Address (slug)');
    await user.type(input, '-2');
    await user.click(screen.getByRole('button', { name: 'Change address' }));

    await waitFor(() =>
      expect(input).toHaveAccessibleDescription(
        'This address is already used by another organisation',
      ),
    );
  });
});
