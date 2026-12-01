// The demo organisation: a read-only member account, a public status page and four
// monitors with 30 days of made-up history, written straight to the database (no network
// calls). Run with `npm run db:seed:demo`; the entry point is seed-demo.ts.
//
// Safe to run again: it deletes and recreates only the demo organisation (found by its
// slug, and only if nobody but the demo account belongs to it), never other data.
import { and, eq, ne } from 'drizzle-orm';
import { generateToken } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { hashPassword } from '../lib/password.js';
import { alertIdempotencyKey } from '../modules/alerts/deliveries.js';
import { revokeAllRefreshTokens } from '../modules/auth/refresh-tokens.js';
import { evaluateCheck, type MonitorState } from '../worker/incident-state.js';
import { rollUpCompleteDays } from '../worker/maintenance.js';
import type { MonitorScheduler } from '../worker/scheduler.js';
import type { Database } from './client.js';
import {
  alertChannels,
  alertDeliveries,
  checks,
  incidents,
  memberships,
  monitors,
  organizations,
  users,
} from './schema.js';

export const DEMO_ORG = { name: 'Demo: Acme Cloud', slug: 'acme-demo' } as const;
export const DEFAULT_DEMO_EMAIL = 'demo@example.com';

const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_DAYS = 30;
// Every 5 minutes: about 8,600 checks per monitor over 30 days. Enough for smooth charts,
// small enough to insert in a few seconds.
const INTERVAL_SECONDS = 300;
const INSERT_BATCH = 4_000;
const FAILURE_THRESHOLD = 3;

/**
 * Refuses to run in production unless explicitly allowed: the seed deletes and recreates
 * an organisation, which nobody should do to a live server by accident.
 */
export function assertDemoSeedAllowed(nodeEnv: string, allowDemoSeed: boolean): void {
  if (nodeEnv === 'production' && !allowDemoSeed) {
    throw new Error('Refusing to seed demo data in production. Set ALLOW_DEMO_SEED=true.');
  }
}

/**
 * mulberry32: a tiny pseudo-random generator. The same seed always gives the same numbers,
 * so every run creates the same history (only shifted to end "now").
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface FakeCheck {
  checkedAt: Date;
  ok: boolean;
  statusCode: number | null;
  responseTimeMs: number | null;
  error: string | null;
}

/** A window in the history, in days before the end (fractions allowed: 8.5 = 8 days 12 h). */
interface Window {
  daysAgo: number;
  hours: number;
}

interface DemoMonitorSpec {
  name: string;
  url: string;
  /** Typical response time in ms. */
  baseMs: number;
  /** Failing windows: the first 503s, every later one times out. */
  outages?: Window[];
  /** A window where responses are about 6× slower (but still succeed). */
  slow?: Window;
  /** Paused this many days ago: no checks after that, and the worker skips it. */
  pausedDaysAgo?: number;
}

// The URLs are the IANA example domains, made for documentation: the active monitors keep
// checking them every 5 minutes after seeding, which costs nobody anything.
const MONITORS: DemoMonitorSpec[] = [
  { name: 'Demo: Website', url: 'https://example.com/', baseMs: 120 },
  {
    name: 'Demo: API',
    url: 'https://example.org/',
    baseMs: 180,
    outages: [
      { daysAgo: 21.4, hours: 0.5 },
      { daysAgo: 8.9, hours: 0.75 },
    ],
  },
  {
    name: 'Demo: Checkout',
    url: 'https://example.net/',
    baseMs: 240,
    slow: { daysAgo: 14, hours: 30 },
  },
  {
    name: 'Demo: Legacy dashboard',
    url: 'https://example.com/legacy',
    baseMs: 300,
    pausedDaysAgo: 5,
  },
];

const inWindow = (t: number, end: number, w: Window) =>
  t >= end - w.daysAgo * DAY_MS && t < end - w.daysAgo * DAY_MS + w.hours * 60 * 60 * 1000;

/** The fake check history of one monitor, oldest first. Pure: same inputs, same output. */
export function generateHistory(spec: DemoMonitorSpec, seed: number, end: Date): FakeCheck[] {
  const random = seededRandom(seed);
  const endMs = end.getTime();
  const stopMs = spec.pausedDaysAgo ? endMs - spec.pausedDaysAgo * DAY_MS : endMs;
  const result: FakeCheck[] = [];

  for (let t = endMs - HISTORY_DAYS * DAY_MS; t <= stopMs; t += INTERVAL_SECONDS * 1000) {
    // Mostly close to the base, with an occasional slow outlier like real networks have.
    const jitter = 0.75 + random() * 0.5;
    const spike = random() < 0.02 ? 2 + random() * 2 : 1;
    const slowdown = spec.slow && inWindow(t, endMs, spec.slow) ? 5 + random() * 2 : 1;
    const responseTimeMs = Math.round(spec.baseMs * jitter * spike * slowdown);

    const outage = spec.outages?.findIndex((w) => inWindow(t, endMs, w)) ?? -1;
    if (outage === 0) {
      result.push({
        checkedAt: new Date(t),
        ok: false,
        statusCode: 503,
        responseTimeMs: Math.round(40 + random() * 30),
        error: 'Unexpected status 503 (expected 2xx or 3xx)',
      });
    } else if (outage > 0) {
      result.push({
        checkedAt: new Date(t),
        ok: false,
        statusCode: null,
        responseTimeMs: null,
        error: 'Timed out after 10000 ms',
      });
    } else {
      result.push({
        checkedAt: new Date(t),
        ok: true,
        statusCode: 200,
        responseTimeMs,
        error: null,
      });
    }
  }
  return result;
}

interface DerivedIncident {
  startedAt: Date;
  resolvedAt: Date | null;
  cause: string | null;
}

/**
 * Runs the history through the real incident state machine, so demo incidents follow the
 * same rules as live ones: open after FAILURE_THRESHOLD failures in a row, starting at the
 * first failure of the streak, resolved by the first success.
 */
export function deriveIncidents(history: FakeCheck[]) {
  let state: MonitorState = {
    status: 'pending',
    consecutiveFailures: 0,
    failureThreshold: FAILURE_THRESHOLD,
    isPaused: false,
  };
  const found: DerivedIncident[] = [];
  history.forEach((check, i) => {
    const { nextState, events } = evaluateCheck(state, check);
    for (const event of events) {
      if (event.type === 'opened') {
        const streakStart = history[i - nextState.consecutiveFailures + 1]!.checkedAt;
        found.push({ startedAt: streakStart, resolvedAt: null, cause: event.cause });
      } else {
        found.at(-1)!.resolvedAt = check.checkedAt;
      }
    }
    state = { ...state, ...nextState };
  });
  return { incidents: found, finalState: state };
}

export interface DemoSeedOptions {
  email: string;
  password: string;
  /** "Now" for the history; tests pass a fixed date. */
  now?: Date;
}

export interface DemoSeedResult {
  orgId: string;
  slug: string;
  userId: string;
  monitorIds: string[];
  checks: number;
  incidents: number;
}

/**
 * Creates (or recreates) the demo organisation. Everything is one transaction, so a failed
 * run leaves the previous demo intact. Job schedulers are updated after the commit.
 */
export async function seedDemo(
  db: Database,
  scheduler: MonitorScheduler,
  { email, password, now = new Date() }: DemoSeedOptions,
): Promise<DemoSeedResult> {
  // Line the history up with the check interval, so every run has the same shape.
  const end = new Date(
    Math.floor(now.getTime() / (INTERVAL_SECONDS * 1000)) * INTERVAL_SECONDS * 1000,
  );
  const passwordHash = await hashPassword(password);
  const normalizedEmail = email.trim().toLowerCase();

  const { result, oldMonitorIds, newMonitors } = await db.transaction(async (tx) => {
    // The demo account must not be a real person's account: refuse if that email already
    // belongs to someone who is a member of any other organisation.
    const [existingUser] = await tx.select().from(users).where(eq(users.email, normalizedEmail));
    const [existingOrg] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.slug, DEMO_ORG.slug));

    if (existingUser) {
      const otherOrgs = await tx
        .select({ orgId: memberships.orgId })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .where(and(eq(memberships.userId, existingUser.id), ne(organizations.slug, DEMO_ORG.slug)));
      if (otherOrgs.length > 0) {
        throw new AppError(
          409,
          'DEMO_EMAIL_IN_USE',
          `${normalizedEmail} belongs to a real account`,
        );
      }
    }

    // Likewise, the slug must be the demo organisation and not a real one that took it.
    // Signing up always creates an owner; the demo organisation only ever has members.
    let oldMonitorIds: string[] = [];
    if (existingOrg) {
      const editors = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(and(eq(memberships.orgId, existingOrg.id), ne(memberships.role, 'member')));
      if (editors.length > 0) {
        throw new AppError(409, 'DEMO_SLUG_IN_USE', `"${DEMO_ORG.slug}" is a real organisation`);
      }
      oldMonitorIds = (
        await tx
          .select({ id: monitors.id })
          .from(monitors)
          .where(eq(monitors.orgId, existingOrg.id))
      ).map((m) => m.id);
      // Cascades to monitors, checks, roll-ups, incidents, channels, deliveries, memberships.
      await tx.delete(organizations).where(eq(organizations.id, existingOrg.id));
    }

    let userId: string;
    if (existingUser) {
      userId = existingUser.id;
      await tx.update(users).set({ passwordHash, name: 'Demo Viewer' }).where(eq(users.id, userId));
      // A new password ends every session that used the old one.
      await revokeAllRefreshTokens(tx, userId);
    } else {
      const [user] = await tx
        .insert(users)
        .values({ email: normalizedEmail, passwordHash, name: 'Demo Viewer' })
        .returning();
      userId = user!.id;
    }

    const [org] = await tx.insert(organizations).values(DEMO_ORG).returning();
    const orgId = org!.id;
    await tx.insert(memberships).values({ userId, orgId, role: 'member' });

    // Disabled, so a live incident never sends real email; it exists to show deliveries.
    const [channel] = await tx
      .insert(alertChannels)
      .values({
        orgId,
        type: 'email',
        name: 'Demo: on-call email',
        config: { to: 'oncall@example.com' },
        enabled: false,
      })
      .returning();

    let checkCount = 0;
    let incidentCount = 0;
    const newMonitors: { id: string; intervalSeconds: number; isPaused: boolean }[] = [];

    for (const [index, spec] of MONITORS.entries()) {
      const history = generateHistory(spec, 1_000 + index, end);
      const { incidents: derived, finalState } = deriveIncidents(history);
      const isPaused = spec.pausedDaysAgo !== undefined;

      const [monitor] = await tx
        .insert(monitors)
        .values({
          orgId,
          name: spec.name,
          url: spec.url,
          intervalSeconds: INTERVAL_SECONDS,
          failureThreshold: FAILURE_THRESHOLD,
          isPaused,
          isPublic: true,
          status: isPaused ? 'paused' : finalState.status,
          consecutiveFailures: finalState.consecutiveFailures,
          lastCheckedAt: history.at(-1)!.checkedAt,
          createdAt: history[0]!.checkedAt,
        })
        .returning();
      const monitorId = monitor!.id;
      newMonitors.push({ id: monitorId, intervalSeconds: INTERVAL_SECONDS, isPaused });

      for (let i = 0; i < history.length; i += INSERT_BATCH) {
        const batch = history.slice(i, i + INSERT_BATCH).map((c) => ({ ...c, monitorId }));
        await tx.insert(checks).values(batch);
      }
      checkCount += history.length;

      for (const found of derived) {
        const [incident] = await tx
          .insert(incidents)
          .values({ monitorId, ...found })
          .returning();
        incidentCount += 1;
        // What the alert worker would have recorded: one email per event, sent first try.
        const events = [
          { event: 'opened' as const, at: found.startedAt },
          ...(found.resolvedAt ? [{ event: 'resolved' as const, at: found.resolvedAt }] : []),
        ];
        await tx.insert(alertDeliveries).values(
          events.map(({ event, at }) => ({
            channelId: channel!.id,
            incidentId: incident!.id,
            event,
            status: 'sent' as const,
            attempts: 1,
            idempotencyKey: alertIdempotencyKey(incident!.id, event, channel!.id),
            createdAt: at,
            updatedAt: at,
          })),
        );
      }
    }

    // The same roll-up the nightly job runs, limited to the demo monitors, so the status
    // page bars (roll-ups) and the charts (raw checks) agree.
    await rollUpCompleteDays(
      tx,
      newMonitors.map((m) => m.id),
    );

    return {
      oldMonitorIds,
      newMonitors,
      result: {
        orgId,
        slug: DEMO_ORG.slug,
        userId,
        monitorIds: newMonitors.map((m) => m.id),
        checks: checkCount,
        incidents: incidentCount,
      },
    };
  });

  // Redis after the commit: stop checks for the old monitors, start them for the new ones
  // (the paused one is unscheduled), without waiting for a worker restart.
  for (const id of oldMonitorIds) await scheduler.unschedule(id);
  for (const monitor of newMonitors) await scheduler.schedule(monitor);

  return result;
}

/** A password for the demo account when none is configured: 16 random URL-safe characters. */
export const generateDemoPassword = () => generateToken(12);
