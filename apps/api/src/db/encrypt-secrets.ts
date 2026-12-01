// Data migration: brings every stored webhook signing secret up to date with the current
// encryption key. Plaintext secrets (stored before encryption existed) are encrypted, and
// secrets encrypted with an older key version are re-encrypted with the current one, which
// is how a key rotation finishes.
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
      const version = keyVersionOf(config.secret);
      if (version === keyring.currentVersion) continue;

      const plaintext = version === null ? config.secret : decryptSecret(config.secret, keyring);
      await tx
        .update(alertChannels)
        .set({ config: { ...config, secret: encryptSecret(plaintext, keyring) } })
        .where(eq(alertChannels.id, id));
      updated += 1;
    }
    return updated;
  });
}
