import { and, asc, desc, eq } from 'drizzle-orm';
import { ORG_QUOTAS } from '../../config/constants.js';
import type { Database } from '../../db/client.js';
import {
  alertChannels,
  alertDeliveries,
  incidents,
  monitors,
  type AlertChannelConfig,
} from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { assertUnderQuota } from '../../lib/quota.js';
import { assertSafeUrl, type UrlSafetyOptions } from '../../lib/url-safety.js';
import { decryptSecret, encryptSecret, type SecretKeyring } from '../../lib/secret-box.js';
import { generateWebhookSecret } from '../../lib/webhook-signature.js';
import { buildTestNotification } from './notification.js';
import type { Notifier } from './notifier.js';
import type { CreateAlertChannelInput, UpdateAlertChannelInput } from './schemas.js';

export type AlertChannel = typeof alertChannels.$inferSelect;

/**
 * A channel as the API returns it. The webhook secret is never included (it's shown
 * once, when the channel is created), and the webhook URL is cut down to its origin:
 * Slack and Discord webhook URLs are themselves secrets (anyone holding one can post).
 */
export type PublicAlertChannel = Omit<AlertChannel, 'config'> & {
  config: { url: string } | { to: string };
};

export function maskWebhookUrl(url: string): string {
  return `${new URL(url).origin}/…`;
}

/**
 * The stored webhook URL is encrypted, so it is decrypted here only to cut it down to its
 * origin. If it can't be decrypted (wrong key), the API still answers instead of failing.
 */
export function toPublicChannel(channel: AlertChannel, keyring: SecretKeyring): PublicAlertChannel {
  const { config } = channel;
  if (!('url' in config)) return { ...channel, config: { to: config.to } };
  let url: string;
  try {
    url = maskWebhookUrl(decryptSecret(config.url, keyring));
  } catch {
    url = '(unreadable: check ALERT_SECRET_KEY)';
  }
  return { ...channel, config: { url } };
}

// Tenant isolation, as for monitors: every query filters on the channel id AND the org id.
const inOrg = (orgId: string, channelId: string) =>
  and(eq(alertChannels.id, channelId), eq(alertChannels.orgId, orgId));

const channelNotFound = () => new AppError(404, 'NOT_FOUND', 'Alert channel not found');

export async function listChannels(db: Database, orgId: string): Promise<AlertChannel[]> {
  return db
    .select()
    .from(alertChannels)
    .where(eq(alertChannels.orgId, orgId))
    .orderBy(asc(alertChannels.createdAt), asc(alertChannels.id));
}

export async function getChannel(
  db: Database,
  orgId: string,
  channelId: string,
): Promise<AlertChannel> {
  const [channel] = await db.select().from(alertChannels).where(inOrg(orgId, channelId));
  if (!channel) throw channelNotFound();
  return channel;
}

export interface ChannelWriteDeps {
  db: Database;
  urlSafety: UrlSafetyOptions;
  /** Webhook secrets are stored encrypted with this keyring's current key. */
  secrets: SecretKeyring;
}

/** Creates a channel. For a webhook, also returns its new signing secret (only time it's shown). */
export async function createChannel(
  { db, urlSafety, secrets }: ChannelWriteDeps,
  orgId: string,
  input: CreateAlertChannelInput,
): Promise<{ channel: AlertChannel; secret?: string }> {
  let config: AlertChannelConfig;
  let secret: string | undefined;
  if (input.type === 'webhook') {
    // The worker will POST to this URL, so it gets the same SSRF guard as monitor URLs.
    // The guard sees the plaintext; only the stored copy is encrypted (Slack and Discord
    // webhook URLs are credentials: anyone holding one can post).
    await assertSafeUrl(input.url, urlSafety);
    secret = generateWebhookSecret();
    config = { url: encryptSecret(input.url, secrets), secret: encryptSecret(secret, secrets) };
  } else {
    config = { to: input.to };
  }

  const [channel] = await db.transaction(async (tx) => {
    await assertUnderQuota(tx, orgId, alertChannels, ORG_QUOTAS.alertChannels, 'alert channels');
    return tx
      .insert(alertChannels)
      .values({ orgId, type: input.type, name: input.name, enabled: input.enabled, config })
      .returning();
  });
  return { channel: channel!, ...(secret && { secret }) };
}

export async function updateChannel(
  { db, urlSafety, secrets }: ChannelWriteDeps,
  orgId: string,
  channelId: string,
  patch: UpdateAlertChannelInput,
): Promise<AlertChannel> {
  const existing = await getChannel(db, orgId, channelId);
  const { config } = existing;

  let nextConfig: AlertChannelConfig = config;
  if ('url' in config) {
    if (patch.to !== undefined) throw wrongField('to', 'email');
    // Compared with the decrypted URL: the ciphertext changes on every encryption.
    if (patch.url !== undefined && patch.url !== decryptSecret(config.url, secrets)) {
      await assertSafeUrl(patch.url, urlSafety);
      // Same secret: the receiver keeps verifying with the value it already has.
      nextConfig = { ...config, url: encryptSecret(patch.url, secrets) };
    }
  } else {
    if (patch.url !== undefined) throw wrongField('url', 'webhook');
    if (patch.to !== undefined) nextConfig = { to: patch.to };
  }

  const [channel] = await db
    .update(alertChannels)
    .set({
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.enabled !== undefined && { enabled: patch.enabled }),
      config: nextConfig,
    })
    .where(inOrg(orgId, channelId))
    .returning();
  // Deleted between the read and the write.
  if (!channel) throw channelNotFound();
  return channel;
}

const wrongField = (field: string, type: string) =>
  new AppError(400, 'INVALID_FIELD', `\`${field}\` only applies to ${type} channels`);

export async function deleteChannel(db: Database, orgId: string, channelId: string): Promise<void> {
  const deleted = await db
    .delete(alertChannels)
    .where(inOrg(orgId, channelId))
    .returning({ id: alertChannels.id });
  if (deleted.length === 0) throw channelNotFound();
}

/**
 * Sends a test notification right away (not through the queue), so the user sees at
 * once whether the channel works. Works on disabled channels too: testing before
 * enabling is the point. Nothing is stored.
 */
export async function sendTestNotification(
  { db, notifier }: { db: Database; notifier: Notifier },
  orgId: string,
  channelId: string,
): Promise<void> {
  const channel = await getChannel(db, orgId, channelId);
  try {
    await notifier.send(channel, buildTestNotification(channel.name));
  } catch (error) {
    // 502: our server is fine; the channel's receiver refused or couldn't be reached.
    const message = error instanceof Error ? error.message : 'Delivery failed';
    throw new AppError(502, 'DELIVERY_FAILED', message);
  }
}

/** A delivery with what the alerts page shows next to it. No channel config, so no secrets. */
export interface DeliveryWithContext {
  id: string;
  event: (typeof alertDeliveries.$inferSelect)['event'];
  status: (typeof alertDeliveries.$inferSelect)['status'];
  attempts: number;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  channelId: string;
  channelName: string;
  channelType: AlertChannel['type'];
  incidentId: string;
  monitorId: string;
  monitorName: string;
}

/**
 * The org's most recent alert deliveries across all channels, newest first. Deliveries
 * belong to an org through their channel, so the join on alert_channels.org_id is the
 * tenant filter.
 */
export async function listRecentDeliveries(
  db: Database,
  orgId: string,
  limit: number,
): Promise<DeliveryWithContext[]> {
  return db
    .select({
      id: alertDeliveries.id,
      event: alertDeliveries.event,
      status: alertDeliveries.status,
      attempts: alertDeliveries.attempts,
      lastError: alertDeliveries.lastError,
      createdAt: alertDeliveries.createdAt,
      updatedAt: alertDeliveries.updatedAt,
      channelId: alertChannels.id,
      channelName: alertChannels.name,
      channelType: alertChannels.type,
      incidentId: incidents.id,
      monitorId: monitors.id,
      monitorName: monitors.name,
    })
    .from(alertDeliveries)
    .innerJoin(alertChannels, eq(alertDeliveries.channelId, alertChannels.id))
    .innerJoin(incidents, eq(alertDeliveries.incidentId, incidents.id))
    .innerJoin(monitors, eq(incidents.monitorId, monitors.id))
    .where(eq(alertChannels.orgId, orgId))
    .orderBy(desc(alertDeliveries.createdAt), desc(alertDeliveries.id))
    .limit(limit);
}
