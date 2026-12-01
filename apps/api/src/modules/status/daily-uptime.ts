// Daily uptime per monitor, per UTC day, for the status page bars.
//
// Everything that reads daily uptime goes through getDailyUptime. Complete days come from
// the daily_monitor_stats roll-up (raw checks are deleted after 30 days); today, which is
// never rolled up, comes from raw checks.
import { sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';

export interface DayUptime {
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string;
  /** Percentage of successful checks that day (0–100, two decimals); null = no data. */
  uptime: number | null;
  checks: number;
  okChecks: number;
}

/**
 * The last `days` UTC days (today included, oldest first) for each monitor. A day without
 * checks (paused, not created yet, worker down) has `uptime: null`: we don't know how the
 * site did, so it is "no data", never 100%.
 *
 * A complete day uses its roll-up row. A complete day without one (only between a deploy
 * and the first maintenance run, or if a run failed) falls back to raw checks, so the
 * page never shows a gap that the raw data could fill.
 */
export async function getDailyUptime(
  db: Database,
  monitorIds: string[],
  days: number,
): Promise<Map<string, DayUptime[]>> {
  const result = new Map<string, DayUptime[]>();
  if (monitorIds.length === 0) return result;

  const ids = sql`array[${sql.join(
    monitorIds.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;
  // Today's date in UTC, and the first day of the window. Comparing checked_at against a
  // timestamptz (UTC midnight) keeps the (monitor_id, checked_at) index usable.
  const today = sql`(now() at time zone 'utc')::date`;
  const firstDay = sql`(${today} - ${days - 1}::int)`;

  const rows = await db.execute<{
    monitor_id: string;
    day: string;
    uptime: number | null;
    checks: number;
    ok_checks: number;
  }>(sql`
    with days as (
      select d::date as day
      from generate_series(${firstDay}, ${today}, interval '1 day') as d
    ),
    rolled_up as (
      select monitor_id, day, checks, ok_checks
      from daily_monitor_stats
      where monitor_id = any(${ids}) and day >= ${firstDay} and day < ${today}
    ),
    -- Raw checks only cover the last 30 days (retention), so this stays a small scan.
    raw as (
      select
        monitor_id,
        (checked_at at time zone 'utc')::date as day,
        count(*)::int as checks,
        (count(*) filter (where ok))::int as ok_checks
      from checks
      where monitor_id = any(${ids})
        and checked_at >= (${firstDay})::timestamp at time zone 'utc'
      group by 1, 2
    ),
    per_day as (
      select * from rolled_up
      union all
      select raw.* from raw
      where not exists (
        select 1 from rolled_up r where r.monitor_id = raw.monitor_id and r.day = raw.day
      )
    )
    select
      m.id as monitor_id,
      to_char(days.day, 'YYYY-MM-DD') as day,
      round(100.0 * per_day.ok_checks / nullif(per_day.checks, 0), 2)::float8 as uptime,
      coalesce(per_day.checks, 0) as checks,
      coalesce(per_day.ok_checks, 0) as ok_checks
    from unnest(${ids}) as m(id)
    cross join days
    left join per_day on per_day.monitor_id = m.id and per_day.day = days.day
    order by m.id, days.day
  `);

  for (const row of rows.rows) {
    const list = result.get(row.monitor_id) ?? [];
    list.push({ date: row.day, uptime: row.uptime, checks: row.checks, okChecks: row.ok_checks });
    result.set(row.monitor_id, list);
  }
  return result;
}
