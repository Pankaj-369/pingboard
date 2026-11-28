// Helpers for API tests: an app wired to the test DB/Redis, and shortcuts for
// registering users and handling the refresh cookie.
import type { Express } from 'express';
import request, { type Response } from 'supertest';
import { buildApp, type AppOptions } from '../src/app.js';
import { REFRESH_COOKIE_NAME } from '../src/config/constants.js';
import { signAccessToken } from '../src/modules/auth/access-token.js';
import { testDb, testRedis } from './db.js';

/** A generous auth rate limit, so tests that register many users don't hit it. */
const TEST_AUTH_RATE_LIMIT = { limit: 10_000, windowMs: 60_000 };

export function buildTestApp(options: AppOptions = {}): Express {
  return buildApp(
    { db: testDb, redis: testRedis },
    { authRateLimit: TEST_AUTH_RATE_LIMIT, ...options },
  );
}

/** The full Set-Cookie line for the refresh cookie, or undefined if none was set. */
export function getRefreshSetCookie(res: Response): string | undefined {
  const header = res.headers['set-cookie'] as string[] | string | undefined;
  const cookies = Array.isArray(header) ? header : header ? [header] : [];
  return cookies.find((cookie) => cookie.startsWith(`${REFRESH_COOKIE_NAME}=`));
}

/** Just "pb_refresh=<value>", ready to send back in a Cookie header. */
export function getRefreshCookie(res: Response): string {
  const setCookie = getRefreshSetCookie(res);
  if (!setCookie) throw new Error('Response did not set the refresh cookie');
  return setCookie.split(';')[0]!;
}

let counter = 0;

export interface RegisteredUser {
  user: { id: string; email: string; name: string };
  accessToken: string;
  refreshCookie: string;
  password: string;
}

/** Registers a new user (and their org) through the real API. */
export async function registerUser(
  app: Express,
  overrides: Partial<{
    email: string;
    password: string;
    name: string;
    organizationName: string;
  }> = {},
): Promise<RegisteredUser> {
  counter += 1;
  const body = {
    email: `user${counter}-${Date.now()}@example.com`,
    password: 'correct horse battery',
    name: 'Test User',
    organizationName: `Org ${counter}`,
    ...overrides,
  };
  const res = await request(app).post('/api/auth/register').send(body);
  if (res.status !== 201) {
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  const resBody = res.body as { accessToken: string; user: RegisteredUser['user'] };
  return { ...resBody, refreshCookie: getRefreshCookie(res), password: body.password };
}

/** An Authorization header for a user id, without going through login. */
export async function authHeader(userId: string): Promise<{ Authorization: string }> {
  return { Authorization: `Bearer ${await signAccessToken(userId)}` };
}
