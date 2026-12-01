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
    // `npm run test:coverage`: v8's built-in coverage, no instrumentation step.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/db/migrations/**'],
      reporter: ['text-summary', 'json-summary'],
      // About 2 points below the numbers when this was added (89.1 / 87.2 / 86.0 / 90.0),
      // so a drop fails CI without every small refactor doing so. Raise as coverage grows.
      thresholds: { statements: 87, branches: 85, functions: 84, lines: 88 },
    },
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
