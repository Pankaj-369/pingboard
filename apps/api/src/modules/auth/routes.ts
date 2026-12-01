import { Router, type CookieOptions, type Request, type Response } from 'express';
import type { AppDeps } from '../../app.js';
import { REFRESH_COOKIE_NAME } from '../../config/constants.js';
import { env } from '../../config/env.js';
import { tokensMatch } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { getUserId, requireAuth } from '../../middleware/auth.js';
import { createRateLimiter, type RateLimitOptions } from '../../middleware/rate-limit.js';
import { loginSchema, registerSchema } from './schemas.js';
import * as authService from './service.js';

// The refresh cookie is only sent to /api/auth/*, never to the rest of the API.
// httpOnly: page JavaScript (and so XSS) can't read it.
// sameSite=lax: browsers don't attach it to cross-site POSTs, which blocks CSRF.
const COOKIE_PATH = '/api/auth';
const baseCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: COOKIE_PATH,
};

function setRefreshCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(REFRESH_COOKIE_NAME, token, { ...baseCookieOptions, expires: expiresAt });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, baseCookieOptions);
}

function readRefreshCookie(req: Request): string | undefined {
  const value: unknown = req.cookies?.[REFRESH_COOKIE_NAME];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Sets the cookie and returns the body for register/login/refresh. */
function sendSession(res: Response, status: number, session: authService.Session): void {
  setRefreshCookie(res, session.refreshToken.token, session.refreshToken.expiresAt);
  res.status(status).json({ accessToken: session.accessToken, user: session.user });
}

const invalidRefresh = () =>
  new AppError(401, 'INVALID_REFRESH_TOKEN', 'Session expired, please log in again');

/** One answer for a missing and a wrong code, so a guesser learns nothing from it. */
const invalidInvite = () =>
  new AppError(403, 'INVALID_INVITE_CODE', 'A valid invite code is required to register');

/** How long browsers may cache GET /registration. It only changes on a redeploy. */
const REGISTRATION_INFO_MAX_AGE_SECONDS = 300;

export function authRouter(
  { db, redis }: AppDeps,
  rateLimit: RateLimitOptions,
  inviteCode: string | undefined,
): Router {
  const router = Router();
  // Strict limit where passwords (or invite codes) are guessed. Refresh tokens are 256
  // random bits, so guessing them is hopeless and /refresh doesn't need this limit.
  const credentialsLimiter = createRateLimiter(redis, 'auth', rateLimit);
  // Same strict numbers, but its own counter: opening the register page must not use
  // up the login attempts of everyone behind the same IP.
  const registrationInfoLimiter = createRateLimiter(redis, 'auth-registration', rateLimit);

  // Public: tells the register page whether to show the invite code field.
  router.get('/registration', registrationInfoLimiter, (_req, res) => {
    res
      .set('Cache-Control', `public, max-age=${REGISTRATION_INFO_MAX_AGE_SECONDS}`)
      .json({ inviteRequired: inviteCode !== undefined });
  });

  router.post('/register', credentialsLimiter, async (req, res) => {
    const input = registerSchema.parse(req.body);
    if (inviteCode !== undefined && !tokensMatch(input.inviteCode ?? '', inviteCode)) {
      throw invalidInvite();
    }
    sendSession(res, 201, await authService.register(db, input));
  });

  router.post('/login', credentialsLimiter, async (req, res) => {
    const input = loginSchema.parse(req.body);
    sendSession(res, 200, await authService.login(db, input));
  });

  router.post('/refresh', async (req, res) => {
    const token = readRefreshCookie(req);
    if (!token) throw invalidRefresh();

    const outcome = await authService.refresh(db, token);
    if (outcome.kind === 'refreshed') {
      sendSession(res, 200, outcome.session);
      return;
    }

    clearRefreshCookie(res);
    if (outcome.kind === 'reused') {
      req.log.warn(
        { userId: outcome.userId },
        'Refresh token reuse detected; all sessions revoked',
      );
      throw new AppError(
        401,
        'REFRESH_TOKEN_REUSED',
        'This session was used elsewhere. Please log in again',
      );
    }
    throw invalidRefresh();
  });

  // No requireAuth: logging out must work even after the access token has expired.
  router.post('/logout', async (req, res) => {
    const token = readRefreshCookie(req);
    if (token) await authService.logout(db, token);
    clearRefreshCookie(res);
    res.status(204).end();
  });

  router.get('/me', requireAuth, async (req, res) => {
    res.json(await authService.getMe(db, getUserId(req)));
  });

  return router;
}
