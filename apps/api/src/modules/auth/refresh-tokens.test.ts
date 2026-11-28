import { describe, expect, it } from 'vitest';
import { testDb } from '../../../test/db.js';
import { createUser } from '../../../test/factories.js';
import { issueRefreshToken, rotateRefreshToken } from './refresh-tokens.js';

describe('rotateRefreshToken', () => {
  it('lets only one of two simultaneous refreshes with the same token succeed', async () => {
    const user = await createUser();
    const { token } = await issueRefreshToken(testDb, user.id);

    // Both start at once; the row lock makes the second wait for the first to commit.
    const results = await Promise.all([
      rotateRefreshToken(testDb, token),
      rotateRefreshToken(testDb, token),
    ]);

    const kinds = results.map((r) => r.kind).sort();
    expect(kinds).toEqual(['reused', 'rotated']);
  });

  it('treats a token as invalid from the moment it expires', async () => {
    const user = await createUser();
    const issuedAt = new Date('2026-01-01T00:00:00Z');
    const { token, expiresAt } = await issueRefreshToken(testDb, user.id, issuedAt);

    const result = await rotateRefreshToken(testDb, token, expiresAt);

    expect(result.kind).toBe('invalid');
  });
});
