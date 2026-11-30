import { Link } from 'react-router';
import { Button } from '../components/Button';
import { formatResponseTime, formatTimeAgo, formatUptime } from '../lib/format';
import type { MonitorWithStats } from '../lib/monitors-api';
import { StatusBadge } from './StatusBadge';

interface MonitorTableProps {
  monitors: MonitorWithStats[];
  /** Row actions; omitted for members, who can only look. */
  actions?: {
    onEdit: (monitor: MonitorWithStats) => void;
    onTogglePause: (monitor: MonitorWithStats) => void;
    onDelete: (monitor: MonitorWithStats) => void;
    /** The monitor whose pause/resume request is in flight. */
    busyId?: string;
  };
}

const HEADER = 'px-4 py-3 text-left text-xs font-medium tracking-wide text-zinc-500 uppercase';
const CELL = 'px-4 py-3 text-sm whitespace-nowrap';

export function MonitorTable({ monitors, actions }: MonitorTableProps) {
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white">
      <table className="min-w-full divide-y divide-zinc-200">
        <thead className="bg-zinc-50">
          <tr>
            <th scope="col" className={HEADER}>
              Status
            </th>
            <th scope="col" className={HEADER}>
              Name
            </th>
            <th scope="col" className={HEADER}>
              Uptime (24 h)
            </th>
            <th scope="col" className={HEADER}>
              Avg response
            </th>
            <th scope="col" className={HEADER}>
              Last checked
            </th>
            {actions && (
              <th scope="col" className={HEADER}>
                <span className="sr-only">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {monitors.map((monitor) => (
            <tr key={monitor.id}>
              <td className={CELL}>
                <StatusBadge status={monitor.status} />
              </td>
              <td className={`${CELL} max-w-xs`}>
                <Link
                  to={`/monitors/${monitor.id}`}
                  className="block truncate font-medium text-zinc-900 hover:text-accent-700 hover:underline"
                >
                  {monitor.name}
                </Link>
                <p className="truncate text-zinc-500">{monitor.url}</p>
              </td>
              <td className={`${CELL} text-zinc-700 tabular-nums`}>
                {formatUptime(monitor.uptime24h)}
              </td>
              <td className={`${CELL} text-zinc-700 tabular-nums`}>
                {formatResponseTime(monitor.avgResponseMs24h)}
              </td>
              <td className={`${CELL} text-zinc-500`}>
                {monitor.lastCheckedAt ? (
                  <time
                    dateTime={monitor.lastCheckedAt}
                    title={new Date(monitor.lastCheckedAt).toLocaleString()}
                  >
                    {formatTimeAgo(monitor.lastCheckedAt)}
                  </time>
                ) : (
                  formatTimeAgo(null)
                )}
              </td>
              {actions && (
                <td className={`${CELL} text-right`}>
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      aria-label={`Edit ${monitor.name}`}
                      onClick={() => actions.onEdit(monitor)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`${monitor.isPaused ? 'Resume' : 'Pause'} ${monitor.name}`}
                      loading={actions.busyId === monitor.id}
                      onClick={() => actions.onTogglePause(monitor)}
                    >
                      {monitor.isPaused ? 'Resume' : 'Pause'}
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Delete ${monitor.name}`}
                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                      onClick={() => actions.onDelete(monitor)}
                    >
                      Delete
                    </Button>
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
