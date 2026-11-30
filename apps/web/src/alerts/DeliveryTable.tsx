import { Link } from 'react-router';
import { formatDateTime } from '../lib/format';
import type { Delivery } from '../lib/alerts-api';

const STATUS: Record<Delivery['status'], { label: string; className: string }> = {
  sent: { label: 'Sent', className: 'bg-emerald-50 text-emerald-700' },
  failed: { label: 'Failed', className: 'bg-red-50 text-red-700' },
  pending: { label: 'Pending', className: 'bg-zinc-100 text-zinc-600' },
};

const HEADER = 'px-4 py-2 text-left text-xs font-medium tracking-wide text-zinc-500 uppercase';
const CELL = 'px-4 py-2 text-sm whitespace-nowrap';

/** The latest alerts sent (or being retried), newest first. */
export function DeliveryTable({ deliveries }: { deliveries: Delivery[] }) {
  if (deliveries.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-zinc-300 bg-white px-4 py-6 text-sm text-zinc-500">
        No alerts sent yet. They appear here when an incident opens or resolves.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white">
      <table className="min-w-full divide-y divide-zinc-200">
        <thead className="bg-zinc-50">
          <tr>
            {['Time', 'Monitor', 'Event', 'Channel', 'Status', 'Attempts'].map((title) => (
              <th key={title} scope="col" className={HEADER}>
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {deliveries.map((delivery) => {
            const status = STATUS[delivery.status];
            return (
              <tr key={delivery.id}>
                <td className={`${CELL} text-zinc-500`}>{formatDateTime(delivery.createdAt)}</td>
                <td className={CELL}>
                  <Link
                    to={`/monitors/${delivery.monitorId}`}
                    className="font-medium text-zinc-900 hover:underline"
                  >
                    {delivery.monitorName}
                  </Link>
                </td>
                <td className={`${CELL} text-zinc-700`}>
                  {delivery.event === 'opened' ? 'Incident opened' : 'Incident resolved'}
                </td>
                <td className={`${CELL} text-zinc-700`}>{delivery.channelName}</td>
                <td className={CELL}>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${status.className}`}
                  >
                    {status.label}
                  </span>
                  {delivery.lastError && (
                    <span className="ml-2 text-zinc-500">{delivery.lastError}</span>
                  )}
                </td>
                <td className={`${CELL} text-zinc-700 tabular-nums`}>{delivery.attempts}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
