// The monitor page against a fake API: stat cards, range switching, recent checks,
// incidents, live updates and a monitor that doesn't exist.
import { screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Check, Incident, Monitor, MonitorStats, SeriesPoint } from '../lib/monitors-api';
import { apiError, createFakeApi, json, me, renderApp, session } from '../test/render-app';

const BASE = 'GET /api/orgs/o1/monitors/m1';

const monitor: Monitor = {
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
};

const points = (avg: number | null): SeriesPoint[] =>
  [0, 1, 2].map((i) => ({
    bucket: new Date(Date.UTC(2026, 10, 30, 12, i * 15)).toISOString(),
    avgResponseMs: avg,
    checks: avg === null ? 0 : 4,
    failures: 0,
  }));

const stats = (range: '24h' | '7d', avg: number): MonitorStats => ({
  uptime: { '24h': 99.5, '7d': 99.95, '30d': null },
  avgResponseMs: { '24h': 120, '7d': 180, '30d': null },
  series: { range, bucket: range === '24h' ? '15 minutes' : '2 hours', points: points(avg) },
});

const checks: Check[] = [
  {
    id: 2,
    checkedAt: '2026-11-30T12:01:00Z',
    ok: true,
    statusCode: 200,
    responseTimeMs: 110,
    error: null,
  },
  {
    id: 1,
    checkedAt: '2026-11-30T12:00:00Z',
    ok: false,
    statusCode: null,
    responseTimeMs: null,
    error: 'Timed out after 10000 ms',
  },
];

const incidents: Incident[] = [
  {
    id: 'i2',
    monitorId: 'm1',
    startedAt: '2026-11-30T11:00:00Z',
    resolvedAt: null,
    cause: 'HTTP 503',
  },
  {
    id: 'i1',
    monitorId: 'm1',
    startedAt: '2026-11-29T08:00:00Z',
    resolvedAt: '2026-11-29T08:12:00Z',
    cause: 'Timed out after 10000 ms',
  },
];

function monitorApi() {
  return createFakeApi({
    'POST /api/auth/refresh': () => json(200, session()),
    'GET /api/auth/me': () => json(200, me()),
    [BASE]: () => json(200, { monitor }),
    [`${BASE}/stats?range=24h`]: () => json(200, stats('24h', 120)),
    [`${BASE}/stats?range=7d`]: () => json(200, stats('7d', 180)),
    [`${BASE}/checks`]: () => json(200, { checks }),
    [`${BASE}/incidents`]: () => json(200, { incidents }),
  });
}

/** The panel (card) whose heading is `title`, once the page has rendered it. */
const panel = async (title: string) =>
  (await screen.findByRole('heading', { name: title })).closest('div')!.parentElement!;

describe('monitor page', () => {
  // The page is lazy-loaded (it brings the chart library). Load it once up front so the
  // first test doesn't spend its waiting time on the import.
  beforeAll(() => import('./MonitorDetailPage'));

  it('shows the monitor, its uptime cards, recent checks and incidents', async () => {
    renderApp('/monitors/m1', monitorApi());

    expect(await screen.findByRole('heading', { name: 'Homepage' })).toBeInTheDocument();
    expect(await screen.findByText('99.95%')).toBeInTheDocument();
    expect(screen.getByText('Uptime (24 h)').nextSibling).toHaveTextContent('99.5%');
    expect(screen.getByText('Uptime (30 d)').nextSibling).toHaveTextContent('—');
    expect(screen.getByText('Avg response (24 h)').nextSibling).toHaveTextContent('120 ms');

    const recent = await panel('Recent checks');
    expect(await within(recent).findByText('Timed out after 10000 ms')).toBeInTheDocument();
    expect(within(recent).getByText('HTTP 200')).toBeInTheDocument();

    const incidentPanel = await panel('Incidents');
    expect(await within(incidentPanel).findByText('Ongoing')).toBeInTheDocument();
    expect(within(incidentPanel).getByText('Resolved after 12m')).toBeInTheDocument();
  });

  it('switches the chart range and asks the API for that range', async () => {
    const api = monitorApi();
    const { user } = renderApp('/monitors/m1', api);
    await screen.findByText('Avg response (24 h)');

    await user.click(screen.getByRole('button', { name: '7 d' }));

    expect(screen.getByRole('button', { name: '7 d' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('Avg response (7 d)')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText('Avg response (7 d)').nextSibling).toHaveTextContent('180 ms'),
    );
    expect(api.requests.map((r) => r.route)).toContain(`${BASE}/stats?range=7d`);
  });

  it('says so when the range has no checks', async () => {
    const api = monitorApi();
    api.handlers[`${BASE}/stats?range=24h`] = () =>
      json(200, {
        ...stats('24h', 0),
        series: { range: '24h', bucket: '15 minutes', points: points(null) },
      });
    renderApp('/monitors/m1', api);

    expect(await screen.findByText('No checks in this period yet.')).toBeInTheDocument();
  });

  it('adds live checks to the top of the list and updates the status', async () => {
    const api = monitorApi();
    const { openStream } = renderApp('/monitors/m1', api);
    await within(await panel('Recent checks')).findByText('HTTP 200');
    await waitFor(() => expect(openStream()).toBeDefined());

    openStream()!.emit({
      type: 'check',
      monitorId: 'm1',
      status: 'down',
      check: {
        checkedAt: '2026-11-30T12:02:00Z',
        ok: false,
        statusCode: 503,
        responseTimeMs: 35,
        error: null,
      },
    });

    const recent = await panel('Recent checks');
    expect(await within(recent).findByText('HTTP 503')).toBeInTheDocument();
    expect(within(recent).getAllByRole('row')[1]).toHaveTextContent('HTTP 503');
    expect(await screen.findByText('Down')).toBeInTheDocument();
    expect(api.requests.filter((r) => r.route === `${BASE}/checks`)).toHaveLength(1);
  });

  it('refetches the incidents when one opens', async () => {
    const api = monitorApi();
    const { openStream } = renderApp('/monitors/m1', api);
    await within(await panel('Incidents')).findByText('Ongoing');
    await waitFor(() => expect(openStream()).toBeDefined());

    openStream()!.emit({ type: 'incident.opened', monitorId: 'm1' });

    await waitFor(() =>
      expect(api.requests.filter((r) => r.route === `${BASE}/incidents`)).toHaveLength(2),
    );
  });

  it('reports a monitor that does not exist', async () => {
    const api = monitorApi();
    api.handlers[BASE] = () => apiError(404, 'NOT_FOUND', 'Monitor not found');
    renderApp('/monitors/m1', api);

    expect(await screen.findByRole('alert')).toHaveTextContent('This monitor does not exist');
    expect(screen.getByRole('link', { name: '← Monitors' })).toHaveAttribute('href', '/monitors');
  });

  it('is reached from the dashboard by clicking the monitor name', async () => {
    const api = monitorApi();
    api.handlers['GET /api/orgs/o1/monitors'] = () =>
      json(200, { monitors: [{ ...monitor, uptime24h: 99.5, avgResponseMs24h: 120 }] });
    const { user } = renderApp('/monitors', api);

    await user.click(await screen.findByRole('link', { name: 'Homepage' }));

    expect(await screen.findByText('Uptime (7 d)')).toBeInTheDocument();
  });
});
