// Runs inside every test file (vitest `setupFiles`).
import { afterAll, beforeAll } from 'vitest';
import { resetDatabase, testPool, testRedis } from './db.js';

beforeAll(async () => {
  await resetDatabase();
  await testRedis.flushdb();
});

afterAll(async () => {
  await Promise.all([testPool.end(), testRedis.quit()]);
});
