import { formatDateTime, formatDuration } from '../lib/format';
import type { Incident } from '../lib/monitors-api';

/** The monitor's incidents, newest first; an open one is marked as ongoing. */
export function IncidentList({ incidents }: { incidents: Incident[] }) {
  if (incidents.length === 0) {
    return <p className="px-4 py-6 text-sm text-zinc-500">No incidents. All good so far.</p>;
  }

  return (
    <ul className="divide-y divide-zinc-100">
      {incidents.map((incident) => (
        <li key={incident.id} className="px-4 py-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-zinc-900">{formatDateTime(incident.startedAt)}</span>
            {incident.resolvedAt ? (
              <span className="text-zinc-500">
                Resolved after{' '}
                {formatDuration(Date.parse(incident.resolvedAt) - Date.parse(incident.startedAt))}
              </span>
            ) : (
              // No running duration: it would need a clock ticking in the page to stay true.
              <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
                Ongoing
              </span>
            )}
          </div>
          {incident.cause && <p className="mt-1 text-zinc-600">{incident.cause}</p>}
        </li>
      ))}
    </ul>
  );
}
