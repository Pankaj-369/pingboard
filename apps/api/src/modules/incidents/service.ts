import { and, eq, isNull } from 'drizzle-orm';
import type { Transaction } from '../../db/client.js';
import { incidents } from '../../db/schema.js';

export type Incident = typeof incidents.$inferSelect;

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
