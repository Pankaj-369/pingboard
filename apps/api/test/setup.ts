// Runs inside every test file (vitest `setupFiles`).
import { afterAll, beforeAll } from 'vitest';
import {
  resetDatabase,
  testAlertsQueue,
  testChecksQueue,
  testOrgEvents,
  testPool,
  testRedis,
} from './db.js';

beforeAll(async () => {
  await resetDatabase();
  await testRedis.flushdb();
});

afterAll(async () => {
  // The queue first: it uses the shared Redis connection.
  await Promise.all([testChecksQueue.close(), testAlertsQueue.close()]);
  await Promise.all([testPool.end(), testRedis.quit(), testOrgEvents.close()]);
});
