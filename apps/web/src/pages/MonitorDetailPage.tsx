import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { ErrorAlert } from '../components/ErrorAlert';
import { Spinner } from '../components/Spinner';
import { StatCard } from '../components/StatCard';
import { useApi } from '../lib/api-context';
import { ApiError } from '../lib/api-client';
import { formatResponseTime, formatTimeAgo, formatUptime } from '../lib/format';
import { toFormErrors } from '../lib/form-errors';
import { monitorPartKey, monitorQueryKey, monitorsApi, type StatsRange } from '../lib/monitors-api';
import { useCurrentOrg } from '../lib/use-me';
import { IncidentList } from '../monitors/IncidentList';
import { RecentChecks } from '../monitors/RecentChecks';
import { ResponseTimeChart } from '../monitors/ResponseTimeChart';
import { StatusBadge } from '../monitors/StatusBadge';

const RANGES: { value: StatsRange; label: string }[] = [
  { value: '24h', label: '24 h' },
  { value: '7d', label: '7 d' },
  { value: '30d', label: '30 d' },
];

/** One monitor: headline numbers, the response-time chart, recent checks and incidents. */
export function MonitorDetailPage() {
  const { monitorId = '' } = useParams();
  const org = useCurrentOrg();
  const client = useApi();
  const [range, setRange] = useState<StatsRange>('24h');
  const orgId = org?.id ?? '';
  const enabled = org !== undefined;

  const monitor = useQuery({
    queryKey: monitorQueryKey(orgId, monitorId),
    queryFn: () => monitorsApi.get(client, orgId, monitorId),
    enabled,
  });
  const stats = useQuery({
    queryKey: [...monitorPartKey(orgId, monitorId, 'stats'), range],
    queryFn: () => monitorsApi.stats(client, orgId, monitorId, range),
    enabled,
    // Keep showing the previous range while the next one loads, instead of a spinner.
    placeholderData: (previous) => previous,
  });
  const checks = useQuery({
    queryKey: monitorPartKey(orgId, monitorId, 'checks'),
    queryFn: () => monitorsApi.checks(client, orgId, monitorId),
    enabled,
  });
  const incidents = useQuery({
    queryKey: monitorPartKey(orgId, monitorId, 'incidents'),
    queryFn: () => monitorsApi.incidents(client, orgId, monitorId),
    enabled,
  });

  const back = (
    <Link to="/monitors" className="text-sm font-medium text-accent-600 hover:underline">
      ← Monitors
    </Link>
  );

  if (monitor.isError) {
    const notFound = monitor.error instanceof ApiError && monitor.error.status === 404;
    return (
      <section className="space-y-4">
        {back}
        <ErrorAlert
          message={
            notFound
              ? 'This monitor does not exist (any more).'
              : (toFormErrors(monitor.error).form ?? '')
          }
        />
      </section>
    );
  }
  if (!monitor.data) {
    return (
      <section className="space-y-4">
        {back}
        <div className="flex justify-center py-12 text-accent-600">
          <Spinner className="size-6" />
        </div>
      </section>
    );
  }

  const m = monitor.data;
  const uptime = stats.data?.uptime;

  return (
    <section className="space-y-6">
      <div>
        {back}
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold text-zinc-900">{m.name}</h1>
          <StatusBadge status={m.status} />
        </div>
        <p className="mt-1 text-sm text-zinc-500">
          {m.method} {m.url} · every {m.intervalSeconds} s · last checked{' '}
          {formatTimeAgo(m.lastCheckedAt).toLowerCase()}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Uptime (24 h)" value={formatUptime(uptime?.['24h'] ?? null)} />
        <StatCard label="Uptime (7 d)" value={formatUptime(uptime?.['7d'] ?? null)} />
        <StatCard label="Uptime (30 d)" value={formatUptime(uptime?.['30d'] ?? null)} />
        <StatCard
          label={`Avg response (${RANGES.find((r) => r.value === range)!.label})`}
          value={formatResponseTime(stats.data?.avgResponseMs[range] ?? null)}
        />
      </dl>

      <Panel
        title="Response time"
        action={
          <div role="group" aria-label="Time range" className="flex gap-1">
            {RANGES.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={range === value}
                onClick={() => setRange(value)}
                className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                  range === value
                    ? 'bg-accent-50 text-accent-700'
                    : 'text-zinc-600 hover:bg-zinc-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        <div className="p-4">
          {stats.isError && <ErrorAlert message={toFormErrors(stats.error).form ?? ''} />}
          {stats.data ? (
            <ResponseTimeChart points={stats.data.series.points} range={stats.data.series.range} />
          ) : (
            !stats.isError && (
              <div className="flex h-64 items-center justify-center text-accent-600">
                <Spinner className="size-6" />
              </div>
            )
          )}
        </div>
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Recent checks">
          {checks.data ? <RecentChecks checks={checks.data} /> : <PanelLoading query={checks} />}
        </Panel>
        <Panel title="Incidents">
          {incidents.data ? (
            <IncidentList incidents={incidents.data} />
          ) : (
            <PanelLoading query={incidents} />
          )}
        </Panel>
      </div>
    </section>
  );
}

function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white">
      <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-4 py-3">
        <h2 className="font-medium text-zinc-900">{title}</h2>
        {action}
      </div>
      {children}
    </div>
  );
}

function PanelLoading({ query }: { query: { isError: boolean; error: unknown } }) {
  return (
    <div className="p-4">
      {query.isError ? (
        <ErrorAlert message={toFormErrors(query.error).form ?? ''} />
      ) : (
        <div className="flex justify-center py-6 text-accent-600">
          <Spinner className="size-5" />
        </div>
      )}
    </div>
  );
}
