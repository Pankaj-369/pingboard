import { DrizzleQueryError } from 'drizzle-orm';
import { expect } from 'vitest';
import { getPgError, PG_ERROR } from '../src/lib/db-errors.js';

/** Postgres SQLSTATE codes the tests check for (same table the app uses). */
export const PG = PG_ERROR;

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

  const pgError = getPgError(error);
  expect(pgError, 'expected a Postgres error').toBeDefined();
  expect(pgError?.code).toBe(code);
  if (constraint) expect(pgError?.constraint).toBe(constraint);
}
