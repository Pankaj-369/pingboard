// Runs once before the whole test run: make sure the test database exists and has
// the latest schema. Each test file then only needs to empty the tables.
import pg from 'pg';
import { runMigrations } from '../src/db/run-migrations.js';
import { getTestConnections } from './test-env.js';

/** Creates the test database if it does not exist yet (e.g. an older Docker volume). */
async function ensureDatabaseExists(databaseUrl: string): Promise<void> {
  const url = new URL(databaseUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  // Connect to the built-in "postgres" database, since the target may not exist yet.
  url.pathname = '/postgres';

  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (rowCount === 0) {
      // CREATE DATABASE can't take a $1 parameter; escapeIdentifier quotes the name safely.
      await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
    }
  } finally {
    await client.end();
  }
}

export default async function setup(): Promise<void> {
  const { databaseUrl } = getTestConnections();
  await ensureDatabaseExists(databaseUrl);
  await runMigrations(databaseUrl);
}
