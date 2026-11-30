import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useParams } from 'react-router';
import { Logo } from '../components/Logo';
import { Spinner } from '../components/Spinner';
import { ApiError } from '../lib/api-client';
import { useApi } from '../lib/api-context';
import { formatDateTime, formatDuration, formatUptime } from '../lib/format';
import type { MonitorStatus } from '../lib/monitors-api';
import {
  statusApi,
  statusPageQueryKey,
  type OverallStatus,
  type PublicStatusPage,
} from '../lib/status-api';
import { DayBars } from '../status/DayBars';
import { CheckIcon, CrossIcon, PauseIcon, WarningIcon } from '../status/StatusIcons';
import { LEVEL_LABEL, type UptimeLevel } from '../status/uptime-level';

/** Refetch now and then while the page is open; the API caches it for 30 s anyway. */
const REFRESH_MS = 60_000;

const BANNER: Record<OverallStatus, { text: string; className: string; icon: ReactNode }> = {
  operational: {
    text: 'All systems operational',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    icon: <CheckIcon className="size-6 shrink-0" />,
  },
  partial_outage: {
    text: 'Partial outage',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
    icon: <WarningIcon className="size-6 shrink-0" />,
  },
  major_outage: {
    text: 'Major outage',
    className: 'bg-red-50 text-red-800 border-red-200',
    icon: <CrossIcon className="size-6 shrink-0" />,
  },
};

const MONITOR_STATUS: Record<MonitorStatus, { text: string; className: string; icon: ReactNode }> =
  {
    up: { text: 'Operational', className: 'text-emerald-700', icon: <CheckIcon /> },
    down: { text: 'Down', className: 'text-red-700', icon: <CrossIcon /> },
    paused: { text: 'Paused', className: 'text-zinc-500', icon: <PauseIcon /> },
    pending: { text: 'Checking…', className: 'text-zinc-500', icon: <PauseIcon /> },
  };

const LEGEND: { level: UptimeLevel; className: string }[] = [
  { level: 'good', className: 'h-3 bg-emerald-500' },
  { level: 'degraded', className: 'h-3 bg-amber-400' },
  { level: 'outage', className: 'h-3 bg-red-500' },
  { level: 'none', className: 'h-1.5 bg-zinc-300' },
];

/** The public status page at /status/:slug. No login; anyone with the link can see it. */
export function StatusPage() {
  const { slug = '' } = useParams();
  const client = useApi();
  const page = useQuery({
    queryKey: statusPageQueryKey(slug),
    queryFn: () => statusApi.page(client, slug),
    refetchInterval: REFRESH_MS,
  });

  return (
    <div className="min-h-screen bg-zinc-50">
      <div className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
        {page.data ? (
          <StatusContent page={page.data} />
        ) : page.isError ? (
          <Message
            title={
              page.error instanceof ApiError && page.error.status === 404
                ? 'Status page not found'
                : 'Could not load this status page'
            }
            text={
              page.error instanceof ApiError && page.error.status === 404
                ? 'Check the address, or ask the organisation for the right link.'
                : 'Please try again in a moment.'
            }
          />
        ) : (
          <div className="flex justify-center py-24 text-accent-600">
            <Spinner className="size-8" />
          </div>
        )}
        <footer className="mt-12 flex items-center justify-center gap-2 text-xs text-zinc-500">
          Powered by <Logo className="text-sm" />
        </footer>
      </div>
    </div>
  );
}

function StatusContent({ page }: { page: PublicStatusPage }) {
  const banner = BANNER[page.overall];
  const open = page.incidents.filter((incident) => incident.resolvedAt === null);
  const past = page.incidents.filter((incident) => incident.resolvedAt !== null);

  return (
    <main className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold text-zinc-900 sm:text-3xl">
          {page.organization.name} status
        </h1>
      </header>

      <div
        role="status"
        className={`flex items-center gap-3 rounded-lg border px-4 py-4 text-lg font-medium ${banner.className}`}
      >
        {banner.icon}
        {banner.text}
      </div>

      {open.length > 0 && <IncidentSection title="Ongoing incidents" incidents={open} />}

      <section
        aria-labelledby="monitors-heading"
        className="rounded-lg border border-zinc-200 bg-white"
      >
        <h2 id="monitors-heading" className="sr-only">
          Services
        </h2>
        <ul className="divide-y divide-zinc-100">
          {page.monitors.map((monitor, index) => {
            const status = MONITOR_STATUS[monitor.status];
            return (
              // No ids on the public page; names may repeat, so the position is part of the key.
              <li key={`${index}-${monitor.name}`} className="space-y-3 px-4 py-5 sm:px-6">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <h3 className="font-medium text-zinc-900">{monitor.name}</h3>
                  <span
                    className={`flex items-center gap-1.5 text-sm font-medium ${status.className}`}
                  >
                    {status.icon}
                    {status.text}
                  </span>
                </div>
                <DayBars monitorName={monitor.name} days={monitor.days} />
                <p className="text-sm text-zinc-600">
                  {monitor.uptime === null
                    ? 'No checks in the last 90 days yet.'
                    : `${formatUptime(monitor.uptime)} uptime over the last 90 days`}
                </p>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-zinc-100 px-4 py-3 text-xs text-zinc-500 sm:px-6">
          {LEGEND.map(({ level, className }) => (
            <span key={level} className="flex items-end gap-1.5">
              <span aria-hidden="true" className={`inline-block w-2 rounded-[1px] ${className}`} />
              {LEVEL_LABEL[level]}
            </span>
          ))}
          <span>· Days are UTC</span>
        </div>
      </section>

      <IncidentSection
        title="Past incidents (last 90 days)"
        incidents={past}
        empty="No incidents in the last 90 days."
      />

      <p className="text-center text-xs text-zinc-500">
        Updated {formatDateTime(page.generatedAt)}
      </p>
    </main>
  );
}

function IncidentSection({
  title,
  incidents,
  empty,
}: {
  title: string;
  incidents: PublicStatusPage['incidents'];
  empty?: string;
}) {
  return (
    <section className="space-y-3">
      <h2 className="font-medium text-zinc-900">{title}</h2>
      {incidents.length === 0 ? (
        <p className="text-sm text-zinc-500">{empty}</p>
      ) : (
        <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 bg-white">
          {incidents.map((incident, index) => (
            <li
              key={`${index}-${incident.monitorName}-${incident.startedAt}`}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm sm:px-6"
            >
              <span className="font-medium text-zinc-900">
                {incident.monitorName} {incident.resolvedAt ? 'was down' : 'is down'}
              </span>
              <span className="text-zinc-500">
                {formatDateTime(incident.startedAt)}
                {incident.resolvedAt
                  ? ` · ${formatDuration(Date.parse(incident.resolvedAt) - Date.parse(incident.startedAt))}`
                  : ' · ongoing'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <main className="py-24 text-center">
      <h1 className="text-2xl font-semibold text-zinc-900">{title}</h1>
      <p className="mt-2 text-sm text-zinc-600">{text}</p>
    </main>
  );
}
