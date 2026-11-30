// Pure helpers for the status page, unit-tested without a database.
import type { DayUptime } from './daily-uptime.js';

export type MonitorStatus = 'pending' | 'up' | 'down' | 'paused';
export type OverallStatus = 'operational' | 'partial_outage' | 'major_outage';

/**
 * The banner at the top of the page, from the public monitors' current statuses:
 * - no monitor down: operational
 * - every watched monitor down: major outage
 * - otherwise: partial outage
 *
 * Paused monitors aren't being watched, so they don't count either way. A monitor that
 * hasn't been checked yet (pending) isn't down.
 */
export function overallStatus(statuses: MonitorStatus[]): OverallStatus {
  const watched = statuses.filter((status) => status !== 'paused');
  const down = watched.filter((status) => status === 'down').length;
  if (down === 0) return 'operational';
  return down === watched.length ? 'major_outage' : 'partial_outage';
}

/**
 * Uptime over the whole window, weighted by checks (a day with 1,440 checks counts more
 * than a day with 10). Days without data are left out, not counted as 100%. Null if
 * there are no checks at all.
 */
export function windowUptime(days: DayUptime[]): number | null {
  const checks = days.reduce((sum, day) => sum + day.checks, 0);
  if (checks === 0) return null;
  const ok = days.reduce((sum, day) => sum + day.okChecks, 0);
  return Math.round((10_000 * ok) / checks) / 100;
}
