import { defineConfig } from 'vitest/config';
import { getTestConnections } from './test/test-env.js';

const { databaseUrl, redisUrl } = getTestConnections();

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup.ts'],
    // Test files share one database and each one empties it first, so they must not
    // run at the same time. Fine at this size; per-worker databases could come later.
    fileParallelism: false,
    // Set before any test file loads, so config/env.ts sees them. The app under test
    // talks to the test database and test Redis, never the dev ones.
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      // Fixed, test-only signing key (not a secret: it only signs tokens in tests).
      JWT_ACCESS_SECRET: 'test-only-jwt-secret-0123456789abcdef',
    },
  },
});
