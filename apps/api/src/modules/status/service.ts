// The public status page: what anyone with the link may see about an organisation.
//
// Only an explicit allow-list of fields leaves this module. No ids (monitors, incidents,
// org), no URLs, no emails, no alert channels and no incident causes (a check error can
// contain hostnames, e.g. a TLS certificate mismatch).
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { incidents, monitors, organizations } from '../../db/schema.js';
import { getDailyUptime } from './daily-uptime.js';
import { overallStatus, windowUptime, type MonitorStatus, type OverallStatus } from './summary.js';

/** How many days of bars and resolved incidents the page shows. */
export const STATUS_PAGE_DAYS = 90;

export interface PublicStatusPage {
  organization: { name: string };
  overall: OverallStatus;
  monitors: {
    name: string;
    status: MonitorStatus;
    /** Over the 90 days, weighted by checks; null without any checks. */
    uptime: number | null;
    /** Oldest first; `uptime: null` means no data that day. */
    days: { date: string; uptime: number | null }[];
  }[];
  /** Open incidents and those resolved in the last 90 days, newest first. */
  incidents: { monitorName: string; startedAt: Date; resolvedAt: Date | null }[];
  generatedAt: Date;
}

/**
 * Builds the page, or returns null if there is nothing public to show: an unknown slug and
 * an org without public monitors give the same answer, so slugs can't be probed.
 */
export async function getPublicStatusPage(
  db: Database,
  slug: string,
): Promise<PublicStatusPage | null> {
  const [org] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.slug, slug));
  if (!org) return null;

  const publicMonitors = await db
    .select({ id: monitors.id, name: monitors.name, status: monitors.status })
    .from(monitors)
    .where(and(eq(monitors.orgId, org.id), eq(monitors.isPublic, true)))
    .orderBy(asc(monitors.createdAt), asc(monitors.id));
  if (publicMonitors.length === 0) return null;

  const ids = publicMonitors.map((monitor) => monitor.id);
  const [daily, recentIncidents] = await Promise.all([
    getDailyUptime(db, ids, STATUS_PAGE_DAYS),
    db
      .select({
        monitorName: monitors.name,
        startedAt: incidents.startedAt,
        resolvedAt: incidents.resolvedAt,
      })
      .from(incidents)
      .innerJoin(monitors, eq(incidents.monitorId, monitors.id))
      .where(
        and(
          inArray(incidents.monitorId, ids),
          or(
            isNull(incidents.resolvedAt),
            gte(incidents.resolvedAt, sql`now() - ${`${STATUS_PAGE_DAYS} days`}::interval`),
          ),
        ),
      )
      .orderBy(desc(incidents.startedAt), desc(incidents.id))
      .limit(100),
  ]);

  return {
    organization: { name: org.name },
    overall: overallStatus(publicMonitors.map((monitor) => monitor.status)),
    monitors: publicMonitors.map((monitor) => {
      const days = daily.get(monitor.id) ?? [];
      return {
        name: monitor.name,
        status: monitor.status,
        uptime: windowUptime(days),
        days: days.map(({ date, uptime }) => ({ date, uptime })),
      };
    }),
    incidents: recentIncidents,
    generatedAt: new Date(),
  };
}
