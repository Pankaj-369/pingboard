// Checks that the constraints and indexes in schema.ts actually do their job
// against a real Postgres, since the rest of the app will rely on them.
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { testDb } from '../../test/db.js';
import {
  createMembership,
  createMonitor,
  createOrganization,
  createUser,
} from '../../test/factories.js';
import { expectPgError, PG } from '../../test/pg-errors.js';
import {
  alertChannels,
  alertDeliveries,
  checks,
  incidents,
  memberships,
  monitors,
  organizations,
  refreshTokens,
  users,
} from './schema.js';

describe('users', () => {
  it('rejects the same email in a different case', async () => {
    await createUser({ email: 'ann@example.com' });

    await expectPgError(
      createUser({ email: 'Ann@Example.com' }),
      PG.UNIQUE_VIOLATION,
      'users_email_lower_unique',
    );
  });
});

describe('organizations', () => {
  it('rejects a duplicate slug', async () => {
    await createOrganization({ slug: 'acme' });

    await expectPgError(
      createOrganization({ slug: 'acme' }),
      PG.UNIQUE_VIOLATION,
      'organizations_slug_unique',
    );
  });

  it('rejects a slug that is not lowercase-kebab-case', async () => {
    await expectPgError(
      createOrganization({ slug: 'Not A Slug' }),
      PG.CHECK_VIOLATION,
      'organizations_slug_format',
    );
  });
});

describe('memberships', () => {
  it('allows only one membership per user and org', async () => {
    const user = await createUser();
    const org = await createOrganization();
    await createMembership({ userId: user.id, orgId: org.id, role: 'owner' });

    await expectPgError(
      createMembership({ userId: user.id, orgId: org.id, role: 'member' }),
      PG.UNIQUE_VIOLATION,
    );
  });

  it('is deleted together with its user', async () => {
    const user = await createUser();
    const org = await createOrganization();
    await createMembership({ userId: user.id, orgId: org.id });

    await testDb.delete(users).where(eq(users.id, user.id));

    expect(await testDb.select().from(memberships).where(eq(memberships.orgId, org.id))).toEqual(
      [],
    );
  });
});

describe('refresh_tokens', () => {
  it('rejects a duplicate token hash', async () => {
    const user = await createUser();
    const token = { userId: user.id, tokenHash: 'abc', expiresAt: new Date() };
    await testDb.insert(refreshTokens).values(token);

    await expectPgError(
      testDb.insert(refreshTokens).values(token),
      PG.UNIQUE_VIOLATION,
      'refresh_tokens_token_hash_unique',
    );
  });
});

describe('monitors', () => {
  it('applies sensible defaults', async () => {
    const org = await createOrganization();

    const monitor = await createMonitor({ orgId: org.id });

    expect(monitor).toMatchObject({
      method: 'GET',
      intervalSeconds: 60,
      failureThreshold: 3,
      status: 'pending',
      consecutiveFailures: 0,
      isPaused: false,
      isPublic: false,
      expectedStatus: null,
    });
  });

  it.each([
    [{ intervalSeconds: 10 }, 'monitors_interval_range'],
    [{ intervalSeconds: 7200 }, 'monitors_interval_range'],
    [{ timeoutMs: 500 }, 'monitors_timeout_range'],
    [{ intervalSeconds: 30, timeoutMs: 30_000 }, 'monitors_timeout_below_interval'],
    [{ expectedStatus: 700 }, 'monitors_expected_status_range'],
    [{ failureThreshold: 0 }, 'monitors_failure_threshold_min'],
  ])('rejects %o (%s)', async (values, constraint) => {
    const org = await createOrganization();

    await expectPgError(
      createMonitor({ orgId: org.id, ...values }),
      PG.CHECK_VIOLATION,
      constraint,
    );
  });

  it('rejects a monitor for an org that does not exist', async () => {
    await expectPgError(
      createMonitor({ orgId: '00000000-0000-0000-0000-000000000000' }),
      PG.FOREIGN_KEY_VIOLATION,
    );
  });

  it('deletes monitors, checks and incidents when the org is deleted', async () => {
    const org = await createOrganization();
    const monitor = await createMonitor({ orgId: org.id });
    await testDb.insert(checks).values({ monitorId: monitor.id, ok: true, statusCode: 200 });
    await testDb.insert(incidents).values({ monitorId: monitor.id });

    await testDb.delete(organizations).where(eq(organizations.id, org.id));

    expect(await testDb.select().from(monitors).where(eq(monitors.id, monitor.id))).toEqual([]);
    expect(await testDb.select().from(checks).where(eq(checks.monitorId, monitor.id))).toEqual([]);
    expect(
      await testDb.select().from(incidents).where(eq(incidents.monitorId, monitor.id)),
    ).toEqual([]);
  });
});

describe('incidents', () => {
  it('allows only one open incident per monitor', async () => {
    const org = await createOrganization();
    const monitor = await createMonitor({ orgId: org.id });
    await testDb.insert(incidents).values({ monitorId: monitor.id });

    await expectPgError(
      testDb.insert(incidents).values({ monitorId: monitor.id }),
      PG.UNIQUE_VIOLATION,
      'incidents_one_open_per_monitor',
    );
  });

  it('allows a new incident once the previous one is resolved', async () => {
    const org = await createOrganization();
    const monitor = await createMonitor({ orgId: org.id });
    const [first] = await testDb.insert(incidents).values({ monitorId: monitor.id }).returning();
    await testDb
      .update(incidents)
      .set({ resolvedAt: new Date() })
      .where(eq(incidents.id, first!.id));

    await testDb.insert(incidents).values({ monitorId: monitor.id });

    const all = await testDb.select().from(incidents).where(eq(incidents.monitorId, monitor.id));
    expect(all).toHaveLength(2);
  });
});

describe('alert_deliveries', () => {
  it('ignores a second insert with the same idempotency key', async () => {
    const org = await createOrganization();
    const monitor = await createMonitor({ orgId: org.id });
    const [channel] = await testDb
      .insert(alertChannels)
      .values({ orgId: org.id, type: 'email', name: 'Ops', config: { to: 'ops@example.com' } })
      .returning();
    const [incident] = await testDb.insert(incidents).values({ monitorId: monitor.id }).returning();
    const delivery = {
      channelId: channel!.id,
      incidentId: incident!.id,
      event: 'opened' as const,
      idempotencyKey: `${incident!.id}:opened:${channel!.id}`,
    };

    // The pattern the alert code will use: ON CONFLICT (idempotency_key) DO NOTHING.
    const insertOnce = () =>
      testDb
        .insert(alertDeliveries)
        .values(delivery)
        .onConflictDoNothing({ target: alertDeliveries.idempotencyKey })
        .returning();

    expect(await insertOnce()).toHaveLength(1);
    expect(await insertOnce()).toHaveLength(0);
  });
});
