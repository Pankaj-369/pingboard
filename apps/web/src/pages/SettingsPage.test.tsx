// The settings page: renaming the organisation (owner only) and the status page link.
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiError, createFakeApi, json, me, renderApp, session } from '../test/render-app';

function settingsApi(role = 'owner') {
  let name = 'Analytical Engines';
  const profile = () => {
    const value = me();
    value.organizations[0]!.role = role;
    value.organizations[0]!.name = name;
    return value;
  };
  return createFakeApi({
    'POST /api/auth/refresh': () => json(200, session()),
    'GET /api/auth/me': () => json(200, profile()),
    'PATCH /api/orgs/o1': (body) => {
      name = (body as { name: string }).name;
      return json(200, { organization: { id: 'o1', name, slug: 'analytical-engines' } });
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

  it('shows the slug and the public status page link', async () => {
    renderApp('/settings', settingsApi('member'));

    expect(await screen.findByText('analytical-engines')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: `${window.location.origin}/status/analytical-engines` }),
    ).toHaveAttribute('href', `${window.location.origin}/status/analytical-engines`);
  });
});
