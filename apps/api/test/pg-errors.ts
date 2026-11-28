import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';
import { expect } from 'vitest';

/** Postgres SQLSTATE codes the tests check for. */
export const PG = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
} as const;

/**
 * Asserts that a query fails with a given Postgres error, and optionally that the
 * named constraint caused it. Drizzle wraps the driver's error in `cause`.
 */
export async function expectPgError(
  query: Promise<unknown>,
  code: string,
  constraint?: string,
): Promise<void> {
  const error: unknown = await query.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, 'expected the query to fail').toBeInstanceOf(DrizzleQueryError);

  const cause = (error as DrizzleQueryError).cause;
  expect(cause).toBeInstanceOf(pg.DatabaseError);
  expect((cause as pg.DatabaseError).code).toBe(code);
  if (constraint) expect((cause as pg.DatabaseError).constraint).toBe(constraint);
}
