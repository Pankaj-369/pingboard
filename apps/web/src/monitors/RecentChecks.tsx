import { formatDateTime, formatResponseTime } from '../lib/format';
import type { Check } from '../lib/monitors-api';

const HEADER = 'px-4 py-2 text-left text-xs font-medium tracking-wide text-zinc-500 uppercase';
const CELL = 'px-4 py-2 text-sm whitespace-nowrap';

/** The latest checks, newest first. Live checks are added at the top as they arrive. */
export function RecentChecks({ checks }: { checks: Check[] }) {
  if (checks.length === 0) return <p className="px-4 py-6 text-sm text-zinc-500">No checks yet.</p>;

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-zinc-200">
        <thead>
          <tr>
            <th scope="col" className={HEADER}>
              Time
            </th>
            <th scope="col" className={HEADER}>
              Result
            </th>
            <th scope="col" className={HEADER}>
              Response
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {checks.map((check) => (
            <tr key={check.checkedAt}>
              <td className={`${CELL} text-zinc-500`}>{formatDateTime(check.checkedAt)}</td>
              <td className={CELL}>
                <span className={check.ok ? 'text-emerald-700' : 'text-red-700'}>
                  {check.ok ? 'OK' : 'Failed'}
                </span>
                <span className="ml-2 text-zinc-500">
                  {check.error ?? (check.statusCode !== null && `HTTP ${check.statusCode}`)}
                </span>
              </td>
              <td className={`${CELL} text-zinc-700 tabular-nums`}>
                {formatResponseTime(check.responseTimeMs)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
