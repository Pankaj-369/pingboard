// Entry point for `npm run db:migrate`. Uses Drizzle's runtime migrator rather than
// drizzle-kit, so production can migrate without installing dev dependencies.
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { keyringFromEnv } from '../lib/secret-box.js';
import { runMigrations } from './run-migrations.js';

try {
  const { secretsEncrypted } = await runMigrations(env.DATABASE_URL, keyringFromEnv(env));
  logger.info({ secretsEncrypted }, 'Migrations applied');
} catch (error) {
  logger.error({ err: error }, 'Migration failed');
  process.exitCode = 1;
}
