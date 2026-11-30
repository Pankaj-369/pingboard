// Display formatting for the dashboard. A dash means "no data yet".

export const formatUptime = (percent: number | null) =>
  percent === null ? '—' : `${Number(percent.toFixed(2))}%`;

export const formatResponseTime = (ms: number | null) => (ms === null ? '—' : `${ms} ms`);

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function formatTimeAgo(iso: string | null, now: number = Date.now()): string {
  if (iso === null) return 'Never';
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return relative.format(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return relative.format(-hours, 'hour');
  return relative.format(-Math.round(hours / 24), 'day');
}
