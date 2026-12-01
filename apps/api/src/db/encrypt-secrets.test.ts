import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDb, testKeyring } from '../../test/db.js';
import { createOrganization } from '../../test/factories.js';
import { decryptSecret, keyringFromEnv, keyVersionOf } from '../lib/secret-box.js';
import { encryptWebhookSecrets } from './encrypt-secrets.js';
import { alertChannels } from './schema.js';

let orgId: string;
beforeAll(async () => {
  orgId = (await createOrganization()).id;
});
// The rotation test leaves a value encrypted with a key only it knows. The next test run's
// migration step (global setup) would rightly refuse to touch it, so clean up.
afterAll(async () => {
  await testDb.delete(alertChannels);
});

/** Inserts a channel row as-is, bypassing the factory's encryption (an old plaintext row). */
async function insertRaw(config: { url: string; secret: string } | { to: string }) {
  const [row] = await testDb
    .insert(alertChannels)
    .values({ orgId, type: 'url' in config ? 'webhook' : 'email', name: 'Raw', config })
    .returning();
  return row!.id;
}

const urlOf = async (id: string) => {
  const [row] = await testDb.select().from(alertChannels).where(eq(alertChannels.id, id));
  const { config } = row!;
  return 'url' in config ? config.url : null;
};

const secretOf = async (id: string) => {
  const [row] = await testDb.select().from(alertChannels).where(eq(alertChannels.id, id));
  const { config } = row!;
  return 'secret' in config ? config.secret : null;
};

describe('encryptWebhookSecrets', () => {
  it('encrypts plaintext secrets, leaves email channels alone, and is idempotent', async () => {
    const webhookId = await insertRaw({ url: 'https://hooks.example.com/a', secret: 'whsec_old' });
    await insertRaw({ to: 'ops@example.com' });

    expect(await encryptWebhookSecrets(testDb, testKeyring)).toBe(1);

    const stored = await secretOf(webhookId);
    expect(stored).toMatch(/^enc:v1:/);
    expect(decryptSecret(stored!, testKeyring)).toBe('whsec_old');
    // The URL is a credential too (Slack, Discord): encrypted the same way.
    const url = await urlOf(webhookId);
    expect(url).toMatch(/^enc:v1:/);
    expect(decryptSecret(url!, testKeyring)).toBe('https://hooks.example.com/a');

    // Second run: nothing left to do, and the value is unchanged.
    expect(await encryptWebhookSecrets(testDb, testKeyring)).toBe(0);
    expect(await secretOf(webhookId)).toBe(stored);
  });

  it('re-encrypts with the new key after a rotation', async () => {
    const id = await insertRaw({ url: 'https://hooks.example.com/b', secret: 'whsec_rotate' });
    await encryptWebhookSecrets(testDb, testKeyring);

    const newKey = Buffer.alloc(32, 9).toString('base64');
    const rotated = keyringFromEnv({
      ALERT_SECRET_KEY: newKey,
      ALERT_SECRET_KEY_VERSION: 2,
      ALERT_SECRET_PREVIOUS_KEYS: `1:${Buffer.from(testKeyring.keys.get(1)!).toString('base64')}`,
    });
    await encryptWebhookSecrets(testDb, rotated);

    const stored = (await secretOf(id))!;
    expect(keyVersionOf(stored)).toBe(2);
    expect(decryptSecret(stored, rotated)).toBe('whsec_rotate');
    // The old key alone can no longer read it.
    expect(() => decryptSecret(stored, testKeyring)).toThrow();
  });
});
