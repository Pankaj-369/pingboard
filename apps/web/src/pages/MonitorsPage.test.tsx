// The dashboard end to end against a fake API: list, add, edit, pause, delete, roles and
// live updates from the event stream.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MonitorWithStats } from '../lib/monitors-api';
import { apiError, createFakeApi, json, me, renderApp, session } from '../test/render-app';

const LIST = 'GET /api/orgs/o1/monitors';

const monitor = (overrides: Partial<MonitorWithStats> = {}): MonitorWithStats => ({
  id: 'm1',
  orgId: 'o1',
  name: 'Homepage',
  url: 'https://example.com',
  method: 'GET',
  intervalSeconds: 60,
  timeoutMs: 10_000,
  expectedStatus: null,
  failureThreshold: 3,
  isPaused: false,
  isPublic: false,
  status: 'up',
  lastCheckedAt: null,
  uptime24h: 99.5,
  avgResponseMs24h: 123,
  ...overrides,
});

/** A signed-in user with the given role, whose org has these monitors. */
function signedInApi(monitors: MonitorWithStats[], role = 'owner') {
  const profile = me();
  profile.organizations[0]!.role = role;
  return createFakeApi({
    'POST /api/auth/refresh': () => json(200, session()),
    'GET /api/auth/me': () => json(200, profile),
    [LIST]: () => json(200, { monitors }),
  });
}

const listRequests = (api: ReturnType<typeof createFakeApi>) =>
  api.requests.filter((r) => r.route === LIST).length;

const rowOf = async (name: string) =>
  (await screen.findByText(name)).closest('tr') as HTMLTableRowElement;

describe('monitors dashboard', () => {
  it('lists monitors with status, URL and 24 h stats', async () => {
    renderApp('/monitors', signedInApi([monitor()]));

    const row = await rowOf('Homepage');
    expect(within(row).getByText('Up')).toBeInTheDocument();
    expect(within(row).getByText('https://example.com')).toBeInTheDocument();
    expect(within(row).getByText('99.5%')).toBeInTheDocument();
    expect(within(row).getByText('123 ms')).toBeInTheDocument();
    expect(within(row).getByText('Never')).toBeInTheDocument();
  });

  it('shows an empty state when there are no monitors', async () => {
    renderApp('/monitors', signedInApi([]));

    expect(await screen.findByText('No monitors yet')).toBeInTheDocument();
  });

  it('updates a row from a live check event without refetching the list', async () => {
    const api = signedInApi([monitor()]);
    const { openStream } = renderApp('/monitors', api);
    await rowOf('Homepage');

    await waitFor(() => expect(openStream()?.url).toBe('/api/orgs/o1/events?ticket=ticket-1'));
    openStream()!.emit({
      type: 'check',
      monitorId: 'm1',
      status: 'down',
      check: {
        checkedAt: new Date().toISOString(),
        ok: false,
        statusCode: 500,
        responseTimeMs: 40,
        error: null,
      },
    });

    const row = await rowOf('Homepage');
    expect(await within(row).findByText('Down')).toBeInTheDocument();
    expect(within(row).getByText('just now')).toBeInTheDocument();
    expect(listRequests(api)).toBe(1);
  });

  it("applies another tab's or member's monitor changes without refetching", async () => {
    const api = signedInApi([monitor()]);
    const { openStream } = renderApp('/monitors', api);
    await rowOf('Homepage');
    await waitFor(() => expect(openStream()).toBeDefined());
    const stream = openStream()!;
    const { uptime24h: _u, avgResponseMs24h: _a, ...plain } = monitor();

    stream.emit({
      type: 'monitor.created',
      monitorId: 'm2',
      monitor: { ...plain, id: 'm2', name: 'API', status: 'pending' },
    });
    expect(await rowOf('API')).toBeInTheDocument();

    stream.emit({
      type: 'monitor.paused',
      monitorId: 'm1',
      monitor: { ...plain, isPaused: true, status: 'paused' },
    });
    const row = await rowOf('Homepage');
    expect(await within(row).findByText('Paused')).toBeInTheDocument();
    // The stats from the list are kept.
    expect(within(row).getByText('99.5%')).toBeInTheDocument();

    stream.emit({ type: 'monitor.deleted', monitorId: 'm2' });
    await waitFor(() => expect(screen.queryByText('API')).not.toBeInTheDocument());
    expect(listRequests(api)).toBe(1);
  });

  it('adds a monitor through the form and reloads the list', async () => {
    const api = signedInApi([]);
    api.handlers['POST /api/orgs/o1/monitors'] = () => json(201, { monitor: monitor() });
    const { user } = renderApp('/monitors', api);

    await user.click(await screen.findByRole('button', { name: 'Add monitor' }));
    const dialog = screen.getByRole('dialog', { name: 'Add monitor' });
    await user.type(within(dialog).getByLabelText('Name'), 'Homepage');
    await user.type(within(dialog).getByLabelText('URL'), 'https://example.com');
    api.handlers[LIST] = () => json(200, { monitors: [monitor()] });
    await user.click(within(dialog).getByRole('button', { name: 'Add monitor' }));

    expect(await rowOf('Homepage')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.requests.find((r) => r.route === 'POST /api/orgs/o1/monitors')?.body).toEqual({
      name: 'Homepage',
      url: 'https://example.com',
      method: 'GET',
      intervalSeconds: 60,
      timeoutMs: 10_000,
      expectedStatus: null,
      failureThreshold: 3,
      isPublic: false,
    });
  });

  it('shows validation errors from the API next to the field', async () => {
    const api = signedInApi([monitor()]);
    api.handlers['PATCH /api/orgs/o1/monitors/m1'] = () =>
      apiError(400, 'VALIDATION_ERROR', 'Invalid request', [
        { path: ['timeoutMs'], message: 'timeoutMs must be less than intervalSeconds × 1000' },
      ]);
    const { user } = renderApp('/monitors', api);

    await user.click(await screen.findByRole('button', { name: 'Edit Homepage' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit monitor' });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Homepage');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    expect(await within(dialog).findByLabelText('Timeout (ms)')).toHaveAccessibleDescription(
      'TimeoutMs must be less than intervalSeconds × 1000',
    );
  });

  it('pauses a monitor', async () => {
    const api = signedInApi([monitor()]);
    api.handlers['POST /api/orgs/o1/monitors/m1/pause'] = () =>
      json(200, { monitor: monitor({ isPaused: true, status: 'paused' }) });
    const { user } = renderApp('/monitors', api);
    const pauseButton = await screen.findByRole('button', { name: 'Pause Homepage' });
    api.handlers[LIST] = () =>
      json(200, { monitors: [monitor({ isPaused: true, status: 'paused' })] });

    await user.click(pauseButton);

    expect(await screen.findByRole('button', { name: 'Resume Homepage' })).toBeInTheDocument();
    expect(api.requests.map((r) => r.route)).toContain('POST /api/orgs/o1/monitors/m1/pause');
  });

  it('deletes a monitor only after confirmation', async () => {
    const api = signedInApi([monitor()]);
    api.handlers['DELETE /api/orgs/o1/monitors/m1'] = () => new Response(null, { status: 204 });
    const { user } = renderApp('/monitors', api);

    await user.click(await screen.findByRole('button', { name: 'Delete Homepage' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete monitor?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.requests.map((r) => r.route)).not.toContain('DELETE /api/orgs/o1/monitors/m1');

    await user.click(screen.getByRole('button', { name: 'Delete Homepage' }));
    api.handlers[LIST] = () => json(200, { monitors: [] });
    await user.click(
      within(screen.getByRole('dialog', { name: 'Delete monitor?' })).getByRole('button', {
        name: 'Delete',
      }),
    );

    expect(await screen.findByText('No monitors yet')).toBeInTheDocument();
    expect(api.requests.map((r) => r.route)).toContain('DELETE /api/orgs/o1/monitors/m1');
  });

  it('shows members the list without add or row actions', async () => {
    renderApp('/monitors', signedInApi([monitor()], 'member'));

    await rowOf('Homepage');
    expect(screen.queryByRole('button', { name: 'Add monitor' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Homepage' })).not.toBeInTheDocument();
  });
});
