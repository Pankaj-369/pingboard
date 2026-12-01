// Small helpers that insert valid rows with sensible defaults, so a test only spells
// out the fields it actually cares about: `await createMonitor({ orgId, intervalSeconds: 30 })`.
import { randomUUID } from 'node:crypto';
import {
  alertChannels,
  alertDeliveries,
  incidents,
  memberships,
  monitors,
  organizations,
  users,
} from '../src/db/schema.js';
import { encryptSecret } from '../src/lib/secret-box.js';
import { testDb, testKeyring } from './db.js';

type NewUser = typeof users.$inferInsert;
type NewOrganization = typeof organizations.$inferInsert;
type NewMonitor = typeof monitors.$inferInsert;
type NewMembership = typeof memberships.$inferInsert;
type NewIncident = typeof incidents.$inferInsert;
type NewAlertChannel = typeof alertChannels.$inferInsert;
type NewAlertDelivery = typeof alertDeliveries.$inferInsert;

/** Short random suffix so emails and slugs never collide between tests. */
const unique = () => randomUUID().slice(0, 8);

export async function createUser(overrides: Partial<NewUser> = {}) {
  const [user] = await testDb
    .insert(users)
    .values({
      email: `user-${unique()}@example.com`,
      // Not a real bcrypt hash; password hashing arrives with the auth module.
      passwordHash: 'not-a-real-hash',
      name: 'Test User',
      ...overrides,
    })
    .returning();
  return user!;
}

export async function createOrganization(overrides: Partial<NewOrganization> = {}) {
  const [org] = await testDb
    .insert(organizations)
    .values({ name: 'Test Org', slug: `test-org-${unique()}`, ...overrides })
    .returning();
  return org!;
}

export async function createMembership(values: NewMembership) {
  const [membership] = await testDb.insert(memberships).values(values).returning();
  return membership!;
}

export async function createMonitor(values: Partial<NewMonitor> & { orgId: string }) {
  const [monitor] = await testDb
    .insert(monitors)
    .values({ name: 'Example', url: 'https://example.com', ...values })
    .returning();
  return monitor!;
}

export async function createIncident(values: Partial<NewIncident> & { monitorId: string }) {
  const [incident] = await testDb
    .insert(incidents)
    .values({ cause: 'Timed out after 10000 ms', ...values })
    .returning();
  return incident!;
}

/**
 * A webhook channel by default; pass `type: 'email', config: { to }` for email. A webhook
 * URL and secret are given in plaintext and stored encrypted, as the API does.
 */
export async function createAlertChannel(values: Partial<NewAlertChannel> & { orgId: string }) {
  const { url, secret, to } = {
    url: 'https://hooks.example.com/abc',
    secret: 'whsec_factory',
    ...values.config,
  } as { url: string; secret: string; to?: string };
  const config = to
    ? { to }
    : { url: encryptSecret(url, testKeyring), secret: encryptSecret(secret, testKeyring) };
  const [channel] = await testDb
    .insert(alertChannels)
    .values({ type: 'webhook', name: 'Ops webhook', ...values, config })
    .returning();
  return channel!;
}

export async function createAlertDelivery(
  values: Partial<NewAlertDelivery> & { channelId: string; incidentId: string },
) {
  const [delivery] = await testDb
    .insert(alertDeliveries)
    .values({
      event: 'opened',
      idempotencyKey: `${values.incidentId}_${values.event ?? 'opened'}_${values.channelId}`,
      ...values,
    })
    .returning();
  return delivery!;
}
