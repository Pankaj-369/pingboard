import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { createDatabase } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { createRedis } from '../src/lib/redis.js';
import { createChecksQueue } from '../src/worker/queues.js';
import { createMonitorScheduler } from '../src/worker/scheduler.js';
import { getTestConnections } from './test-env.js';

const connections = getTestConnections();

/** One pool and one Redis client per test file, closed by test/setup.ts. */
export const { db: testDb, pool: testPool } = createDatabase(connections.databaseUrl);
export const testRedis = createRedis(connections.redisUrl);
/** The real checks queue, on the test Redis. Shares testRedis's connection. */
export const testChecksQueue = createChecksQueue(testRedis);
export const testScheduler = createMonitorScheduler(testChecksQueue);

// The schema module also exports enums and types; keep only the tables.
const tableNames = Object.values(schema as Record<string, unknown>)
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableName(table));

/**
 * Empties every table (and resets identity counters) so each test file starts from
 * a clean database. TRUNCATE is much faster than DELETE and CASCADE handles the
 * foreign keys. The table names come from our own schema, never from user input.
 */
export async function resetDatabase(): Promise<void> {
  const list = sql.join(
    tableNames.map((name) => sql.identifier(name)),
    sql`, `,
  );
  await testDb.execute(sql`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}
