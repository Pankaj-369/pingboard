import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { signAccessToken, verifyAccessToken } from './access-token.js';

const userId = '3f1c2d4e-0000-4000-8000-000000000001';

describe('access tokens', () => {
  it('round-trips the user id', async () => {
    const token = await signAccessToken(userId);

    expect(await verifyAccessToken(token)).toBe(userId);
  });

  it('rejects a token signed with a different key', async () => {
    const otherKey = new TextEncoder().encode('a-completely-different-secret-value-123');
    const token = await signAccessToken(userId, otherKey);

    expect(await verifyAccessToken(token)).toBeNull();
  });

  it('rejects a token whose payload was edited', async () => {
    const [header, , signature] = (await signAccessToken(userId)).split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ sub: 'someone-else' })).toString(
      'base64url',
    );

    expect(await verifyAccessToken(`${header}.${forgedPayload}.${signature}`)).toBeNull();
  });

  it('rejects an expired token', async () => {
    const key = new TextEncoder().encode(process.env.JWT_ACCESS_SECRET);
    const expired = await new SignJWT()
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer('pingboard')
      .setAudience('pingboard-api')
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(key);

    expect(await verifyAccessToken(expired)).toBeNull();
  });

  it('rejects garbage', async () => {
    expect(await verifyAccessToken('not-a-jwt')).toBeNull();
  });
});
