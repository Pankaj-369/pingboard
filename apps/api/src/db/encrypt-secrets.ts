// Data migration: brings every stored webhook URL and signing secret up to date with the
// current encryption key. Plaintext values (stored before encryption existed) are
// encrypted, and values encrypted with an older key version are re-encrypted with the
// current one, which is how a key rotation finishes.
//
// It is TypeScript, not a SQL migration, because the key must never be in the database or
// in a migration file. It runs after the SQL migrations on every `npm run db:migrate` and
// is idempotent: a second run finds nothing to change.
import { eq } from 'drizzle-orm';
import {
  decryptSecret,
  encryptSecret,
  keyVersionOf,
  type SecretKeyring,
} from '../lib/secret-box.js';
import type { Database } from './client.js';
import { alertChannels } from './schema.js';

/** Returns how many channels were updated. */
export async function encryptWebhookSecrets(db: Database, keyring: SecretKeyring): Promise<number> {
  const upToDate = (value: string): string => {
    const version = keyVersionOf(value);
    if (version === keyring.currentVersion) return value;
    return encryptSecret(version === null ? value : decryptSecret(value, keyring), keyring);
  };

  return db.transaction(async (tx) => {
    // Locked, so a channel edited at the same moment can't be overwritten with old data.
    const rows = await tx
      .select({ id: alertChannels.id, config: alertChannels.config })
      .from(alertChannels)
      .where(eq(alertChannels.type, 'webhook'))
      .for('update');

    let updated = 0;
    for (const { id, config } of rows) {
      if (!('secret' in config)) continue;
      const next = { url: upToDate(config.url), secret: upToDate(config.secret) };
      if (next.url === config.url && next.secret === config.secret) continue;

      await tx.update(alertChannels).set({ config: next }).where(eq(alertChannels.id, id));
      updated += 1;
    }
    return updated;
  });
}
