import type { Request, RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { verifyAccessToken } from '../modules/auth/access-token.js';

const unauthenticated = () =>
  new AppError(401, 'UNAUTHENTICATED', 'Missing or invalid access token');

/**
 * Requires `Authorization: Bearer <access token>` and stores the user id on
 * `req.auth`. Only checks the signature and expiry, no DB query, which is the
 * point of a short-lived stateless token.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
  if (!token) throw unauthenticated();

  const userId = await verifyAccessToken(token);
  if (!userId) throw unauthenticated();

  req.auth = { userId };
  next();
};

/** The authenticated user's id. For use in handlers mounted after requireAuth. */
export function getUserId(req: Request): string {
  if (!req.auth) throw unauthenticated();
  return req.auth.userId;
}
