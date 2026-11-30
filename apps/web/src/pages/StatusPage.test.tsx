// The public status page, rendered for a visitor who is not logged in.
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PublicStatusPage } from '../lib/status-api';
import { anonymousHandlers, apiError, createFakeApi, json, renderApp } from '../test/render-app';

const ROUTE = 'GET /api/public/status/acme';

/** 90 days ending on 30 Nov 2026: all 100% except the 2 last days, chosen per test. */
function days(yesterday: number | null, today: number | null) {
  const list = Array.from({ length: 90 }, (_, i): { date: string; uptime: number | null } => {
    const date = new Date(Date.UTC(2026, 10, 30) - (89 - i) * 86_400_000);
    return { date: date.toISOString().slice(0, 10), uptime: 100 };
  });
  list[88]!.uptime = yesterday;
  list[89]!.uptime = today;
  return list;
}

function page(overrides: Partial<PublicStatusPage> = {}): PublicStatusPage {
  return {
    organization: { name: 'Acme' },
    overall: 'partial_outage',
    monitors: [
      { name: 'Website', status: 'up', uptime: 99.98, days: days(null, 99.31) },
      { name: 'API', status: 'down', uptime: 97.5, days: days(100, 80) },
    ],
    incidents: [
      { monitorName: 'API', startedAt: '2026-11-30T10:00:00Z', resolvedAt: null },
      {
        monitorName: 'Website',
        startedAt: '2026-11-20T10:00:00Z',
        resolvedAt: '2026-11-20T10:12:00Z',
      },
    ],
    generatedAt: '2026-11-30T12:00:00Z',
    ...overrides,
  };
}

function statusApi(body: PublicStatusPage = page()) {
  return createFakeApi({ ...anonymousHandlers(), [ROUTE]: () => json(200, body) });
}

describe('public status page', () => {
  // Lazy-loaded page: load it before the first test starts waiting.
  beforeAll(() => import('./StatusPage'));

  it('is shown to visitors who are not logged in', async () => {
    renderApp('/status/acme', statusApi());

    expect(await screen.findByRole('heading', { name: 'Acme status' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Log in' })).not.toBeInTheDocument();
  });

  it.each([
    ['operational', 'All systems operational'],
    ['partial_outage', 'Partial outage'],
    ['major_outage', 'Major outage'],
  ] as const)('shows the %s banner as text', async (overall, text) => {
    renderApp('/status/acme', statusApi(page({ overall })));

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('lists each service with a text status and its 90-day uptime', async () => {
    renderApp('/status/acme', statusApi());

    const website = (await screen.findByRole('heading', { name: 'Website' })).closest('li')!;
    expect(within(website).getByText('Operational')).toBeInTheDocument();
    expect(within(website).getByText('99.98% uptime over the last 90 days')).toBeInTheDocument();
    const api = screen.getByRole('heading', { name: 'API' }).closest('li')!;
    expect(within(api).getByText('Down')).toBeInTheDocument();
  });

  it('splits ongoing and past incidents', async () => {
    renderApp('/status/acme', statusApi());

    const ongoing = (await screen.findByRole('heading', { name: 'Ongoing incidents' }))
      .parentElement!;
    expect(within(ongoing).getByText('API was down')).toBeInTheDocument();
    const past = screen.getByRole('heading', {
      name: 'Past incidents (last 90 days)',
    }).parentElement!;
    expect(within(past).getByText('Website was down')).toBeInTheDocument();
    expect(within(past).getByText(/12m/)).toBeInTheDocument();
  });

  it('lets keyboard users read each day; a day without checks says "no data"', async () => {
    const { user } = renderApp('/status/acme', statusApi());
    const bars = await screen.findByRole('group', { name: /Website: daily uptime/ });

    await user.tab();
    expect(bars).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('30 Nov 2026: 99.31% uptime');

    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tooltip')).toHaveTextContent('29 Nov 2026: no data');
    // The live region tells screen reader users the same.
    expect(
      within(bars.parentElement!).getByText('29 Nov 2026: no data', { selector: 'p' }),
    ).toHaveAttribute('aria-live', 'polite');

    await user.keyboard('{Home}');
    expect(screen.getByRole('tooltip')).toHaveTextContent('2 Sept 2026: 100% uptime');
  });

  it('shows the day under the pointer', async () => {
    renderApp('/status/acme', statusApi());
    const bars = await screen.findByRole('group', { name: /API: daily uptime/ });

    fireEvent.pointerEnter(bars.children[89]!);

    expect(screen.getByRole('tooltip')).toHaveTextContent('30 Nov 2026: 80% uptime');
  });

  it('says so when the page does not exist', async () => {
    const api = createFakeApi({
      ...anonymousHandlers(),
      [ROUTE]: () => apiError(404, 'NOT_FOUND', 'Status page not found'),
    });
    renderApp('/status/acme', api);

    expect(
      await screen.findByRole('heading', { name: 'Status page not found' }),
    ).toBeInTheDocument();
  });
});
