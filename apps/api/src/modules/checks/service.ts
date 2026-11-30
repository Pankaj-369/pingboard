// Reads over a monitor's checks: uptime figures, the response-time series for the chart and
// the most recent checks. All aggregation happens in Postgres, next to the data and on the
// (monitor_id, checked_at desc) index; Node only passes the rows on.
import { desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { checks } from '../../db/schema.js';
import { getMonitor } from '../monitors/service.js';
import { STATS_RANGES, type StatsRange } from './schemas.js';

/** A percentage (0–100, two decimals) or a mean in ms, per window; null without checks. */
export interface WindowStats {
  '24h': number | null;
  '7d': number | null;
  '30d': number | null;
}

export interface SeriesPoint {
  /** Start of the bucket. */
  bucket: Date;
  /** Mean response time of the bucket's checks that got a response; null if none did. */
  avgResponseMs: number | null;
  checks: number;
  failures: number;
}

export interface MonitorStats {
  uptime: WindowStats;
  avgResponseMs: WindowStats;
  series: { range: StatsRange; bucket: string; points: SeriesPoint[] };
}

export type Check = typeof checks.$inferSelect;

// Every bucket boundary is counted from this fixed point, so a bucket always covers the
// same wall-clock span (e.g. 12:00–12:15) no matter when the page is loaded.
const BUCKET_ORIGIN = '2000-01-01T00:00:00Z';

/** Uptime and mean response time for the last 24 h, 7 d and 30 d, in one scan. */
async function windowStats(db: Database, monitorId: string) {
  // `filter (where …)` restricts one aggregate to some rows, so a single pass over the
  // last 30 days fills all six numbers. nullif turns "no checks" into null instead of a
  // division by zero.
  const uptime = (window: string) =>
    sql`round(100.0 * count(*) filter (where ok and checked_at > now() - ${window}::interval)
      / nullif(count(*) filter (where checked_at > now() - ${window}::interval), 0), 2)::float8`;
  const avg = (window: string) =>
    sql`round(avg(response_time_ms) filter (where checked_at > now() - ${window}::interval))::int`;

  const result = await db.execute<{
    uptime_24h: number | null;
    uptime_7d: number | null;
    uptime_30d: number | null;
    avg_24h: number | null;
    avg_7d: number | null;
    avg_30d: number | null;
  }>(sql`
    select
      ${uptime('24 hours')} as uptime_24h,
      ${uptime('7 days')} as uptime_7d,
      ${uptime('30 days')} as uptime_30d,
      ${avg('24 hours')} as avg_24h,
      ${avg('7 days')} as avg_7d,
      ${avg('30 days')} as avg_30d
    from checks
    where monitor_id = ${monitorId} and checked_at > now() - interval '30 days'
  `);
  const row = result.rows[0]!;
  return {
    uptime: { '24h': row.uptime_24h, '7d': row.uptime_7d, '30d': row.uptime_30d },
    avgResponseMs: { '24h': row.avg_24h, '7d': row.avg_7d, '30d': row.avg_30d },
  };
}

/**
 * The chart series: `date_bin` rounds each check's time down to its bucket and the
 * checks are grouped per bucket. `generate_series` lists every bucket of the range, and
 * the left join keeps the empty ones (no checks: paused, or the worker was down), so the
 * chart shows a gap there instead of drawing a line across it.
 */
async function responseTimeSeries(
  db: Database,
  monitorId: string,
  range: StatsRange,
): Promise<SeriesPoint[]> {
  const { length, bucket } = STATS_RANGES[range];
  const stride = sql`${bucket}::interval`;
  const origin = sql`${BUCKET_ORIGIN}::timestamptz`;
  const firstBucket = sql`date_bin(${stride}, now() - ${length}::interval, ${origin})`;

  const result = await db.execute<{
    bucket: Date;
    avg_response_ms: number | null;
    checks: number;
    failures: number;
  }>(sql`
    with buckets as (
      select generate_series(${firstBucket}, date_bin(${stride}, now(), ${origin}), ${stride})
        as bucket
    ),
    per_bucket as (
      select
        date_bin(${stride}, checked_at, ${origin}) as bucket,
        round(avg(response_time_ms))::int as avg_response_ms,
        count(*)::int as checks,
        (count(*) filter (where not ok))::int as failures
      from checks
      where monitor_id = ${monitorId} and checked_at >= ${firstBucket}
      group by 1
    )
    select
      buckets.bucket,
      per_bucket.avg_response_ms,
      coalesce(per_bucket.checks, 0) as checks,
      coalesce(per_bucket.failures, 0) as failures
    from buckets
    left join per_bucket using (bucket)
    order by buckets.bucket
  `);

  return result.rows.map((row) => ({
    // node-postgres parses timestamptz into a Date already; new Date() also covers a string.
    bucket: new Date(row.bucket),
    avgResponseMs: row.avg_response_ms,
    checks: row.checks,
    failures: row.failures,
  }));
}

/** Stats for the monitor page. 404 if the monitor isn't in the org (tenant isolation). */
export async function getMonitorStats(
  db: Database,
  orgId: string,
  monitorId: string,
  range: StatsRange,
): Promise<MonitorStats> {
  await getMonitor(db, orgId, monitorId);
  const [windows, points] = await Promise.all([
    windowStats(db, monitorId),
    responseTimeSeries(db, monitorId, range),
  ]);
  return { ...windows, series: { range, bucket: STATS_RANGES[range].bucket, points } };
}

/** The monitor's most recent checks, newest first. 404 if the monitor isn't in the org. */
export async function listRecentChecks(
  db: Database,
  orgId: string,
  monitorId: string,
  limit: number,
): Promise<Check[]> {
  await getMonitor(db, orgId, monitorId);
  return db
    .select()
    .from(checks)
    .where(eq(checks.monitorId, monitorId))
    .orderBy(desc(checks.checkedAt), desc(checks.id))
    .limit(limit);
}
