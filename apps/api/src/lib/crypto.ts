import { createHash, randomBytes } from 'node:crypto';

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
