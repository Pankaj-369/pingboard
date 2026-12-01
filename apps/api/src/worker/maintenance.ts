// The daily maintenance job: roll raw checks up into daily_monitor_stats, then delete
// data we no longer need. Plain functions over the database, so tests call them directly.
//
// Order matters: roll up first, then delete only raw checks whose day is rolled up. A day
// that failed to roll up (or arrived late) is therefore never lost; it just stays raw
// until a later run rolls it up.
import { sql, type SQL } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Database } from '../db/client.js';

export const RETENTION = {
  /** Raw checks are kept this many complete days (then only the daily roll-up remains). */
  checksDays: 30,
  /** Expired or revoked refresh tokens are kept this long, for investigating account abuse. */
  refreshTokensDays: 30,
  /** Alert delivery history shown on the alerts page. */
  alertDeliveriesDays: 90,
  /**
   * Rows per DELETE. Each batch is its own short statement, so no lock is held for long
   * and the table stays usable while millions of old rows go.
   */
  batchSize: 5_000,
} as const;

/** Midnight UTC at the start of today, as a timestamptz: everything before it is a complete day. */
const startOfTodayUtc = sql`((now() at time zone 'utc')::date)::timestamp at time zone 'utc'`;

/**
 * Rolls up every complete UTC day that has raw checks but no daily_monitor_stats row yet.
 * Today is never rolled up: it isn't over. The first run therefore backfills all history,
 * and later runs only add yesterday (plus any day missed earlier).
 *
 * The upsert makes it idempotent: running it twice gives the same rows.
 * Returns the number of (monitor, day) rows written. `monitorIds` limits it to those
 * monitors (the demo seed uses it so it never touches other organisations' data).
 */
export async function rollUpCompleteDays(
  db: Pick<Database, 'execute'>,
  monitorIds?: string[],
): Promise<number> {
  const onlyThese = monitorIds
    ? sql`and c.monitor_id = any(array[${sql.join(
        monitorIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[])`
    : sql``;
  const result = await db.execute(sql`
    insert into daily_monitor_stats
      (monitor_id, day, checks, ok_checks, uptime_pct, avg_response_ms, p95_response_ms)
    select
      c.monitor_id,
      (c.checked_at at time zone 'utc')::date as day,
      count(*),
      count(*) filter (where c.ok),
      round(100.0 * count(*) filter (where c.ok) / count(*), 2),
      round(avg(c.response_time_ms))::int,
      -- The response time 95% of checks were at or below. Checks without a response
      -- (timeouts, refused connections) have a null time and are left out, like in avg.
      round(percentile_cont(0.95) within group (order by c.response_time_ms))::int
    from checks c
    where c.checked_at < ${startOfTodayUtc}
      ${onlyThese}
      and not exists (
        select 1 from daily_monitor_stats s
        where s.monitor_id = c.monitor_id and s.day = (c.checked_at at time zone 'utc')::date
      )
    group by 1, 2
    on conflict (monitor_id, day) do update set
      checks = excluded.checks,
      ok_checks = excluded.ok_checks,
      uptime_pct = excluded.uptime_pct,
      avg_response_ms = excluded.avg_response_ms,
      p95_response_ms = excluded.p95_response_ms
  `);
  return result.rowCount ?? 0;
}

/** Runs a `delete … limit` statement until a batch comes back short. Returns the total. */
async function deleteInBatches(db: Database, batch: () => SQL): Promise<number> {
  let total = 0;
  for (;;) {
    const { rowCount } = await db.execute(batch());
    total += rowCount ?? 0;
    if ((rowCount ?? 0) < RETENTION.batchSize) return total;
  }
}

/**
 * Deletes raw checks from complete days older than the retention window, but only days
 * that are in daily_monitor_stats. Walking from the stats rows means each lookup uses the
 * (monitor_id, checked_at) index instead of scanning the whole checks table.
 */
export function deleteOldChecks(db: Database): Promise<number> {
  const cutoffDay = sql`((now() at time zone 'utc')::date - ${RETENTION.checksDays}::int)`;
  return deleteInBatches(
    db,
    () => sql`
      delete from checks where id in (
        select c.id
        from daily_monitor_stats s
        join checks c
          on c.monitor_id = s.monitor_id
          and c.checked_at >= s.day::timestamp at time zone 'utc'
          and c.checked_at < (s.day + 1)::timestamp at time zone 'utc'
        where s.day < ${cutoffDay}
        limit ${RETENTION.batchSize}
      )
    `,
  );
}

/** Refresh tokens that expired, or were revoked, more than the retention window ago. */
export function deleteOldRefreshTokens(db: Database): Promise<number> {
  const cutoff = sql`now() - make_interval(days => ${RETENTION.refreshTokensDays})`;
  return deleteInBatches(
    db,
    () => sql`
      delete from refresh_tokens where id in (
        select id from refresh_tokens
        where expires_at < ${cutoff} or revoked_at < ${cutoff}
        limit ${RETENTION.batchSize}
      )
    `,
  );
}

export function deleteOldAlertDeliveries(db: Database): Promise<number> {
  const cutoff = sql`now() - make_interval(days => ${RETENTION.alertDeliveriesDays})`;
  return deleteInBatches(
    db,
    () => sql`
      delete from alert_deliveries where id in (
        select id from alert_deliveries where created_at < ${cutoff} limit ${RETENTION.batchSize}
      )
    `,
  );
}

export interface MaintenanceSummary {
  daysRolledUp: number;
  checksDeleted: number;
  refreshTokensDeleted: number;
  alertDeliveriesDeleted: number;
}

/** The whole job. Logs one line with the counts. */
export async function processMaintenance({
  db,
  log,
}: {
  db: Database;
  log: Logger;
}): Promise<MaintenanceSummary> {
  const summary: MaintenanceSummary = {
    daysRolledUp: await rollUpCompleteDays(db),
    checksDeleted: await deleteOldChecks(db),
    refreshTokensDeleted: await deleteOldRefreshTokens(db),
    alertDeliveriesDeleted: await deleteOldAlertDeliveries(db),
  };
  log.info(summary, 'Daily maintenance done');
  return summary;
}
