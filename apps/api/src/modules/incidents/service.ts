import { and, desc, eq, isNotNull, isNull, type SQL } from 'drizzle-orm';
import type { Database, Transaction } from '../../db/client.js';
import { incidents, monitors } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import type { ListIncidentsQuery } from './schemas.js';

export type Incident = typeof incidents.$inferSelect;

/** An incident as the API returns it: with its monitor's name, for lists across monitors. */
export type IncidentWithMonitor = Incident & { monitorName: string };

// ---------------------------------------------------------------------------
// Writes, used by the worker (and by pausing a monitor) inside a transaction
// ---------------------------------------------------------------------------

/** Opens an incident. The partial unique index allows only one open incident per monitor. */
export async function openIncident(
  tx: Transaction,
  monitorId: string,
  startedAt: Date,
  cause: string | null,
): Promise<Incident> {
  const [incident] = await tx.insert(incidents).values({ monitorId, startedAt, cause }).returning();
  return incident!;
}

/** Resolves the monitor's open incident, if it has one. */
export async function resolveOpenIncident(
  tx: Transaction,
  monitorId: string,
  resolvedAt: Date,
): Promise<Incident | undefined> {
  const [incident] = await tx
    .update(incidents)
    .set({ resolvedAt })
    .where(and(eq(incidents.monitorId, monitorId), isNull(incidents.resolvedAt)))
    .returning();
  return incident;
}

// ---------------------------------------------------------------------------
// Reads, for the API
// ---------------------------------------------------------------------------

/**
 * Incidents have no org_id of their own; they belong to an org through their monitor.
 * Every read joins monitors and filters on monitors.org_id (tenant isolation).
 */
async function listIncidents(
  db: Database,
  orgId: string,
  { status, limit }: ListIncidentsQuery,
  monitorId?: string,
): Promise<IncidentWithMonitor[]> {
  const filters: (SQL | undefined)[] = [
    eq(monitors.orgId, orgId),
    monitorId === undefined ? undefined : eq(incidents.monitorId, monitorId),
    status === 'open' ? isNull(incidents.resolvedAt) : undefined,
    status === 'resolved' ? isNotNull(incidents.resolvedAt) : undefined,
  ];

  return db
    .select({
      id: incidents.id,
      monitorId: incidents.monitorId,
      monitorName: monitors.name,
      startedAt: incidents.startedAt,
      resolvedAt: incidents.resolvedAt,
      cause: incidents.cause,
    })
    .from(incidents)
    .innerJoin(monitors, eq(incidents.monitorId, monitors.id))
    .where(and(...filters))
    .orderBy(desc(incidents.startedAt), desc(incidents.id))
    .limit(limit);
}

/** The org's incidents across all monitors, newest first. */
export function listOrgIncidents(
  db: Database,
  orgId: string,
  query: ListIncidentsQuery,
): Promise<IncidentWithMonitor[]> {
  return listIncidents(db, orgId, query);
}

/** One monitor's incidents, newest first. 404 if the monitor isn't in the org. */
export async function listMonitorIncidents(
  db: Database,
  orgId: string,
  monitorId: string,
  query: ListIncidentsQuery,
): Promise<IncidentWithMonitor[]> {
  // Without this, an unknown (or another org's) monitor would return an empty list
  // instead of the same 404 every other monitor route gives.
  const [monitor] = await db
    .select({ id: monitors.id })
    .from(monitors)
    .where(and(eq(monitors.id, monitorId), eq(monitors.orgId, orgId)));
  if (!monitor) throw new AppError(404, 'NOT_FOUND', 'Monitor not found');
  return listIncidents(db, orgId, query, monitorId);
}
