// The alerts page against a fake API: channels (add, secret shown once, toggle, test,
// delete), recent deliveries and what members may do.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AlertChannel, Delivery } from '../lib/alerts-api';
import { apiError, createFakeApi, json, me, renderApp, session } from '../test/render-app';

const CHANNELS = 'GET /api/orgs/o1/alert-channels';
const DELIVERIES = 'GET /api/orgs/o1/alert-deliveries';

const webhook: AlertChannel = {
  id: 'c1',
  orgId: 'o1',
  name: 'Ops Slack',
  type: 'webhook',
  config: { url: 'https://hooks.example.com/…' },
  enabled: true,
  createdAt: '2026-11-30T10:00:00Z',
};

const delivery: Delivery = {
  id: 'd1',
  event: 'opened',
  status: 'failed',
  attempts: 5,
  lastError: 'HTTP 500',
  createdAt: '2026-11-30T11:00:00Z',
  updatedAt: '2026-11-30T11:08:00Z',
  channelId: 'c1',
  channelName: 'Ops Slack',
  channelType: 'webhook',
  monitorId: 'm1',
  monitorName: 'Checkout',
};

function alertsApi(channels: AlertChannel[] = [webhook], role = 'owner') {
  const profile = me();
  profile.organizations[0]!.role = role;
  return createFakeApi({
    'POST /api/auth/refresh': () => json(200, session()),
    'GET /api/auth/me': () => json(200, profile),
    [CHANNELS]: () => json(200, { channels }),
    [DELIVERIES]: () => json(200, { deliveries: [delivery] }),
  });
}

describe('alerts page', () => {
  it('lists channels with their masked target and the recent deliveries', async () => {
    renderApp('/alerts', alertsApi());

    expect(await screen.findByText('Ops Slack', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('https://hooks.example.com/…')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Enable Ops Slack' })).toBeChecked();

    const row = (await screen.findByRole('link', { name: 'Checkout' })).closest('tr')!;
    expect(within(row).getByText('Incident opened')).toBeInTheDocument();
    expect(within(row).getByText('Failed')).toBeInTheDocument();
    expect(within(row).getByText('HTTP 500')).toBeInTheDocument();
    expect(within(row).getByText('5')).toBeInTheDocument();
  });

  it('adds a webhook and shows its signing secret once', async () => {
    const api = alertsApi([]);
    api.handlers['POST /api/orgs/o1/alert-channels'] = () =>
      json(201, { channel: webhook, secret: 'whsec_abc123' });
    const { user } = renderApp('/alerts', api);

    await user.click(await screen.findByRole('button', { name: 'Add channel' }));
    const dialog = screen.getByRole('dialog', { name: 'Add alert channel' });
    await user.type(within(dialog).getByLabelText('Name'), 'Ops Slack');
    await user.type(within(dialog).getByLabelText('Webhook URL'), 'https://hooks.example.com/x');
    api.handlers[CHANNELS] = () => json(200, { channels: [webhook] });
    await user.click(within(dialog).getByRole('button', { name: 'Add channel' }));

    const secretDialog = await screen.findByRole('dialog', { name: 'Webhook signing secret' });
    expect(within(secretDialog).getByLabelText('Secret')).toHaveValue('whsec_abc123');
    expect(api.requests.find((r) => r.route === 'POST /api/orgs/o1/alert-channels')?.body).toEqual({
      type: 'webhook',
      name: 'Ops Slack',
      url: 'https://hooks.example.com/x',
    });

    await user.click(within(secretDialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Ops Slack', { selector: 'p' })).toBeInTheDocument();
  });

  it('adds an email channel without a secret step', async () => {
    const api = alertsApi([]);
    api.handlers['POST /api/orgs/o1/alert-channels'] = () =>
      json(201, {
        channel: { ...webhook, id: 'c2', type: 'email', config: { to: 'ops@example.com' } },
      });
    const { user } = renderApp('/alerts', api);

    await user.click(await screen.findByRole('button', { name: 'Add channel' }));
    const dialog = screen.getByRole('dialog', { name: 'Add alert channel' });
    await user.click(within(dialog).getByLabelText('Email'));
    await user.type(within(dialog).getByLabelText('Name'), 'On-call');
    await user.type(within(dialog).getByLabelText('Email address'), 'ops@example.com');
    await user.click(within(dialog).getByRole('button', { name: 'Add channel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.requests.find((r) => r.route === 'POST /api/orgs/o1/alert-channels')?.body).toEqual({
      type: 'email',
      name: 'On-call',
      to: 'ops@example.com',
    });
  });

  it('sends a test and reports the result, including a failure', async () => {
    const api = alertsApi();
    api.handlers['POST /api/orgs/o1/alert-channels/c1/test'] = () =>
      apiError(502, 'DELIVERY_FAILED', 'Webhook responded with HTTP 404');
    const { user } = renderApp('/alerts', api);

    await user.click(await screen.findByRole('button', { name: 'Send a test to Ops Slack' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Webhook responded with HTTP 404');

    api.handlers['POST /api/orgs/o1/alert-channels/c1/test'] = () => json(200, { delivered: true });
    await user.click(screen.getByRole('button', { name: 'Send a test to Ops Slack' }));
    expect(await screen.findByText('Test notification sent.')).toBeInTheDocument();
  });

  it('disables a channel', async () => {
    const api = alertsApi();
    api.handlers['PATCH /api/orgs/o1/alert-channels/c1'] = () =>
      json(200, { channel: { ...webhook, enabled: false } });
    const { user } = renderApp('/alerts', api);
    const toggle = await screen.findByRole('switch', { name: 'Enable Ops Slack' });
    api.handlers[CHANNELS] = () => json(200, { channels: [{ ...webhook, enabled: false }] });

    await user.click(toggle);

    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(
      api.requests.find((r) => r.route === 'PATCH /api/orgs/o1/alert-channels/c1')?.body,
    ).toEqual({
      enabled: false,
    });
  });

  it('deletes a channel after confirmation', async () => {
    const api = alertsApi();
    api.handlers['DELETE /api/orgs/o1/alert-channels/c1'] = () =>
      new Response(null, { status: 204 });
    const { user } = renderApp('/alerts', api);

    await user.click(await screen.findByRole('button', { name: 'Delete Ops Slack' }));
    api.handlers[CHANNELS] = () => json(200, { channels: [] });
    await user.click(
      within(screen.getByRole('dialog', { name: 'Delete channel?' })).getByRole('button', {
        name: 'Delete',
      }),
    );

    expect(await screen.findByText(/No channels yet/)).toBeInTheDocument();
    expect(api.requests.map((r) => r.route)).toContain('DELETE /api/orgs/o1/alert-channels/c1');
  });

  it('shows members the channels read-only', async () => {
    renderApp('/alerts', alertsApi([webhook], 'member'));

    expect(await screen.findByRole('switch', { name: 'Enable Ops Slack' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Add channel' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Send a test to Ops Slack' }),
    ).not.toBeInTheDocument();
  });
});
