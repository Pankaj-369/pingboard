import type { ReactNode } from 'react';

/** One headline number with its label, e.g. "Uptime (7 d)  99.95%". */
export function StatCard({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white px-4 py-3">
      <dt className="text-xs font-medium tracking-wide text-zinc-500 uppercase">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold text-zinc-900 tabular-nums">{value}</dd>
    </div>
  );
}
