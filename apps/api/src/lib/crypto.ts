import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** A random, URL-safe token with `bytes` bytes of entropy (default 256 bits). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * SHA-256 hex digest. Used for refresh tokens: they are already 256 random bits, so a
 * fast hash is enough (no salt or bcrypt needed, nothing to brute-force), and it lets
 * us look a token up by its hash with a normal index.
 */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** `a === b` in constant time, so response timing reveals nothing about the secret. */
export function tokensMatch(a: string, b: string): boolean {
  // Hashing first gives both sides the same length, which timingSafeEqual requires.
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}
