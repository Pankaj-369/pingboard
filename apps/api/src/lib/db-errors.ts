import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';

/** Postgres SQLSTATE codes the app reacts to. */
export const PG_ERROR = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
} as const;

/** The driver's error behind a failed Drizzle query, if there is one. */
export function getPgError(error: unknown): pg.DatabaseError | undefined {
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  return cause instanceof pg.DatabaseError ? cause : undefined;
}

/** True if `error` is a foreign-key violation, e.g. the referenced row was deleted. */
export function isForeignKeyViolation(error: unknown): boolean {
  return getPgError(error)?.code === PG_ERROR.FOREIGN_KEY_VIOLATION;
}

/**
 * True if `error` is a unique-constraint violation, optionally of a specific
 * constraint. Lets us insert first and handle "already exists" afterwards, which is
 * race-free, unlike checking with a SELECT before inserting.
 */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const pgError = getPgError(error);
  if (pgError?.code !== PG_ERROR.UNIQUE_VIOLATION) return false;
  return constraint === undefined || pgError.constraint === constraint;
}
