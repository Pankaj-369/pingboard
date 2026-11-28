import { defineConfig } from 'drizzle-kit';

// drizzle-kit does not read .env by itself. Load the repo-root one if present
// (real environment variables win).
try {
  process.loadEnvFile('../../.env');
} catch {
  // No .env file: rely on the real environment.
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  // Only `db:studio` connects; `db:generate` works from the schema file alone.
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  strict: true,
  verbose: true,
});
