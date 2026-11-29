import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

/** The `tx` handle inside `db.transaction(async (tx) => ...)`. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface DatabaseConnection {
  db: Database;
  /** Kept so callers can close the connections on shutdown with `pool.end()`. */
  pool: pg.Pool;
}

/**
 * Creates a connection pool and a Drizzle instance on top of it. A pool reuses a
 * handful of open connections instead of opening a new one for every query.
 * Callers create one per process (server, worker, test file) and pass it down.
 */
export function createDatabase(connectionString: string): DatabaseConnection {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    // Fail fast instead of hanging if Postgres is unreachable.
    connectionTimeoutMillis: 5_000,
  });
  const db = drizzle({ client: pool, schema });
  return { db, pool };
}
