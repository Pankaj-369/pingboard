import { and, eq, isNull } from 'drizzle-orm';
import { REFRESH_TOKEN_TTL_MS } from '../../config/constants.js';
import type { Database } from '../../db/client.js';
import { refreshTokens } from '../../db/schema.js';
import { generateToken, sha256 } from '../../lib/crypto.js';

/** A transaction handle has the same query API as the database itself. */
type Executor = Pick<Database, 'select' | 'insert' | 'update'>;

export interface IssuedRefreshToken {
  id: string;
  /** The raw token. It goes into the cookie and is never stored. */
  token: string;
  expiresAt: Date;
}

export async function issueRefreshToken(
  db: Executor,
  userId: string,
  now = new Date(),
): Promise<IssuedRefreshToken> {
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);
  const [row] = await db
    .insert(refreshTokens)
    .values({ userId, tokenHash: sha256(token), expiresAt })
    .returning({ id: refreshTokens.id });
  return { id: row!.id, token, expiresAt };
}

/** Revokes every still-active refresh token of a user, i.e. logs out all sessions. */
export async function revokeAllRefreshTokens(db: Executor, userId: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
}

/** Revokes one token (logout). Unknown or already-revoked tokens are ignored. */
export async function revokeRefreshToken(db: Executor, rawToken: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(refreshTokens.tokenHash, sha256(rawToken)), isNull(refreshTokens.revokedAt)));
}

export type RotationResult =
  | { kind: 'rotated'; userId: string; next: IssuedRefreshToken }
  | { kind: 'reused'; userId: string }
  | { kind: 'invalid' };

/**
 * Exchanges a refresh token for a new one. Each token works exactly once:
 *
 * - unknown or expired          -> invalid
 * - already revoked (used once) -> reuse: someone holds a copy of an old token, so we
 *                                  can't tell attacker from user. Revoke all of the
 *                                  user's tokens, forcing a fresh login everywhere.
 * - active                      -> revoke it, issue a new one, link old -> new
 *
 * The row is locked (SELECT ... FOR UPDATE), so two requests with the same token are
 * handled one after the other: the second sees it revoked and counts as reuse.
 *
 * Returns a result instead of throwing, on purpose: throwing inside the transaction
 * would roll back the "revoke everything" step we want to keep on reuse.
 */
export async function rotateRefreshToken(
  db: Database,
  rawToken: string,
  now = new Date(),
): Promise<RotationResult> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, sha256(rawToken)))
      .for('update');

    if (!current) return { kind: 'invalid' };

    if (current.revokedAt) {
      await revokeAllRefreshTokens(tx, current.userId);
      return { kind: 'reused', userId: current.userId };
    }

    if (current.expiresAt <= now) return { kind: 'invalid' };

    const next = await issueRefreshToken(tx, current.userId, now);
    await tx
      .update(refreshTokens)
      .set({ revokedAt: now, replacedBy: next.id })
      .where(eq(refreshTokens.id, current.id));

    return { kind: 'rotated', userId: current.userId, next };
  });
}
