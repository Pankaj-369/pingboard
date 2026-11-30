import type { Request, RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { verifyAccessToken } from '../modules/auth/access-token.js';

const unauthenticated = () =>
  new AppError(401, 'UNAUTHENTICATED', 'Missing or invalid access token');

/** Verifies the token and stores the user id on `req.auth`, or throws a 401. */
async function authenticate(req: Request, token: string | undefined): Promise<void> {
  if (!token) throw unauthenticated();

  const userId = await verifyAccessToken(token);
  if (!userId) throw unauthenticated();

  req.auth = { userId };
}

/**
 * Requires `Authorization: Bearer <access token>` and stores the user id on
 * `req.auth`. Only checks the signature and expiry, no DB query, which is the
 * point of a short-lived stateless token.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization;
  await authenticate(
    req,
    header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined,
  );
  next();
};

/**
 * Like requireAuth, but reads the token from `?access_token=`. Only for the SSE route:
 * the browser's EventSource cannot send headers. URLs end up in logs and browser history,
 * so the request logger redacts this parameter, and the token expires within 15 minutes.
 */
export const requireAuthFromQuery: RequestHandler = async (req, _res, next) => {
  const token = req.query.access_token;
  await authenticate(req, typeof token === 'string' ? token : undefined);
  next();
};

/** The authenticated user's id. For use in handlers mounted after requireAuth. */
export function getUserId(req: Request): string {
  if (!req.auth) throw unauthenticated();
  return req.auth.userId;
}
