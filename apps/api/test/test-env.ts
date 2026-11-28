// Shared by vitest.config.ts and the global setup: works out which database and Redis
// the tests use. Tests never touch DATABASE_URL directly, so they can't wipe dev data.

try {
  process.loadEnvFile(new URL('../../../.env', import.meta.url));
} catch {
  // No .env file (e.g. CI): use the real environment.
}

export interface TestConnections {
  databaseUrl: string;
  redisUrl: string;
}

export function getTestConnections(): TestConnections {
  const databaseUrl = process.env.DATABASE_URL_TEST;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL_TEST is not set. Copy .env.example to .env (see README).');
  }
  // Redis logical database 1 by default, keeping test keys apart from dev keys in db 0.
  const redisUrl = process.env.REDIS_URL_TEST ?? 'redis://localhost:6379/1';
  return { databaseUrl, redisUrl };
}
