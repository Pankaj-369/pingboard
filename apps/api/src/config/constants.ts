import { env } from './env.js';

/** Access tokens are short-lived: a stolen one is only useful for 15 minutes. */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

/** Refresh tokens last a week, and each one can be used exactly once (rotation). */
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const REFRESH_COOKIE_NAME = 'pb_refresh';

/**
 * bcrypt work factor: each +1 doubles the time to hash (and to brute-force).
 * 12 takes ~200 ms. Tests use the minimum so the suite stays fast; the hashes are
 * still real bcrypt hashes, just cheaper ones.
 */
export const BCRYPT_COST = env.NODE_ENV === 'test' ? 4 : 12;

/** Login/register attempts allowed per IP per window. */
export const AUTH_RATE_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };
