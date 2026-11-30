// Runs inside every test file (vitest `setupFiles`).
import { afterAll, beforeAll } from 'vitest';
import { resetDatabase, testChecksQueue, testOrgEvents, testPool, testRedis } from './db.js';

beforeAll(async () => {
  await resetDatabase();
  await testRedis.flushdb();
});

afterAll(async () => {
  // The queue first: it uses the shared Redis connection.
  await testChecksQueue.close();
  await Promise.all([testPool.end(), testRedis.quit(), testOrgEvents.close()]);
});
