import type { MonitorStatus } from '../lib/monitors-api';

const STYLES: Record<MonitorStatus, { dot: string; label: string }> = {
  up: { dot: 'bg-emerald-500', label: 'Up' },
  down: { dot: 'bg-red-500', label: 'Down' },
  pending: { dot: 'bg-zinc-400', label: 'Pending' },
  paused: { dot: 'bg-amber-400', label: 'Paused' },
};

/** A coloured dot plus the word, so the status doesn't rely on colour alone. */
export function StatusBadge({ status }: { status: MonitorStatus }) {
  const { dot, label } = STYLES[status];
  return (
    <span className="inline-flex items-center gap-2 text-sm text-zinc-700">
      <span aria-hidden="true" className={`size-2.5 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
