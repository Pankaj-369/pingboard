import { jwtVerify, SignJWT } from 'jose';
import { ACCESS_TOKEN_TTL_SECONDS } from '../../config/constants.js';
import { env } from '../../config/env.js';

const ISSUER = 'pingboard';
const AUDIENCE = 'pingboard-api';
const ALGORITHM = 'HS256';

const secretKey = new TextEncoder().encode(env.JWT_ACCESS_SECRET);

/**
 * Signs a short-lived access token. It is stateless: the API trusts it until it
 * expires without a DB lookup, which is why it must expire quickly.
 */
export function signAccessToken(userId: string, key: Uint8Array = secretKey): Promise<string> {
  return new SignJWT()
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(key);
}

/**
 * Returns the user id inside a valid token, or null if the token is malformed,
 * tampered with, expired, or signed for something else. Pinning the algorithm
 * stops "alg: none" style attacks.
 */
export async function verifyAccessToken(
  token: string,
  key: Uint8Array = secretKey,
): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}
