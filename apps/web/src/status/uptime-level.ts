/**
 * How a day's uptime is drawn. The levels use the status colours (good/warning/critical)
 * and every bar also has a text description, so colour is never the only signal.
 */
export type UptimeLevel = 'good' | 'degraded' | 'outage' | 'none';

export function uptimeLevel(uptime: number | null): UptimeLevel {
  if (uptime === null) return 'none';
  if (uptime >= 99.5) return 'good';
  if (uptime >= 95) return 'degraded';
  return 'outage';
}

export const LEVEL_LABEL: Record<UptimeLevel, string> = {
  good: '99.5% or more',
  degraded: '95 to 99.5%',
  outage: 'Below 95%',
  none: 'No data',
};

/** "30 Nov 2026: 99.31% uptime" or "30 Nov 2026: no data". Dates are UTC days. */
export function describeDay(date: string, uptime: number | null): string {
  const day = new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return uptime === null ? `${day}: no data` : `${day}: ${Number(uptime.toFixed(2))}% uptime`;
}
