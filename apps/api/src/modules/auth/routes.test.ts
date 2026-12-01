import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  getRefreshCookie,
  getRefreshSetCookie,
  registerUser,
} from '../../../test/app.js';
import { testDb, testRedis } from '../../../test/db.js';
import type { ErrorBody } from '../../../test/types.js';
import { memberships, organizations, refreshTokens, users } from '../../db/schema.js';
import { sha256 } from '../../lib/crypto.js';

const app = buildTestApp();

/** "pb_refresh=abc" -> the row for token "abc". */
async function findTokenRow(cookie: string) {
  const raw = cookie.split('=')[1]!;
  const [row] = await testDb
    .select()
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, sha256(raw)));
  return row;
}

const errorCode = (body: unknown) => (body as ErrorBody).error.code;

// expect.any() is typed as any; give it a type once instead of at every use.
const anyString = expect.any(String) as string;

describe('POST /api/auth/register', () => {
  it('creates the user, an organisation and an owner membership', async () => {
    const res = await request(app).post('/api/auth/register').send({
      email: '  Pankaj@Example.com ',
      password: 'correct horse battery',
      name: 'Pankaj',
      organizationName: 'Acme Monitoring',
    });

    expect(res.status).toBe(201);
    const body = res.body as { accessToken: string; user: { id: string; email: string } };
    expect(body.accessToken).toEqual(expect.any(String));
    expect(body.user).toEqual({
      id: anyString,
      email: 'pankaj@example.com',
      name: 'Pankaj',
    });
    expect(res.body).not.toHaveProperty('user.passwordHash');

    const [user] = await testDb.select().from(users).where(eq(users.id, body.user.id));
    expect(user!.passwordHash).toMatch(/^\$2b\$/); // a bcrypt hash, not the password

    const [membership] = await testDb
      .select({ role: memberships.role, slug: organizations.slug })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(eq(memberships.userId, body.user.id));
    expect(membership).toEqual({ role: 'owner', slug: 'acme-monitoring' });
  });

  it('sets the refresh token as an httpOnly cookie scoped to /api/auth', async () => {
    const res = await request(app).post('/api/auth/register').send({
      email: 'cookie@example.com',
      password: 'correct horse battery',
      name: 'C',
      organizationName: 'Cookie Org',
    });

    const setCookie = getRefreshSetCookie(res);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\/api\/auth/);
    expect(setCookie).toMatch(/Expires=/);
  });

  it('rejects an email that is already registered, ignoring case', async () => {
    await registerUser(app, { email: 'dup@example.com' });

    const res = await request(app).post('/api/auth/register').send({
      email: 'DUP@example.com',
      password: 'correct horse battery',
      name: 'Dup',
      organizationName: 'Dup Org',
    });

    expect(res.status).toBe(409);
    expect(errorCode(res.body)).toBe('EMAIL_TAKEN');
  });

  it('gives a second org with the same name a different slug', async () => {
    await registerUser(app, { organizationName: 'Same Name' });
    await registerUser(app, { organizationName: 'Same Name' });

    const orgs = await testDb
      .select({ slug: organizations.slug })
      .from(organizations)
      .where(eq(organizations.name, 'Same Name'));
    const slugs = orgs.map((o) => o.slug).sort();
    expect(slugs[0]).toBe('same-name');
    expect(slugs[1]).toMatch(/^same-name-[0-9a-f]{4}$/);
  });

  it('rejects invalid input with a validation error', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'not-an-email', password: 'short', name: '', organizationName: 'X' });

    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('VALIDATION_ERROR');
  });

  it('rejects a password longer than bcrypt can use (72 bytes)', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'long@example.com',
        password: 'é'.repeat(37),
        name: 'L',
        organizationName: 'L',
      });

    expect(res.status).toBe(400);
  });
});

describe('registration invite code', () => {
  const inviteCode = 'invite-0123456789abcdef';
  const inviteApp = buildTestApp({ registrationInviteCode: inviteCode });
  let counter = 0;
  const register = (app_: typeof app, extra: Record<string, unknown> = {}) =>
    request(app_)
      .post('/api/auth/register')
      .send({
        email: `invite-${++counter}@example.com`,
        password: 'correct horse battery',
        name: 'Invitee',
        organizationName: 'Invited Org',
        ...extra,
      });

  it('GET /registration says whether a code is required, and may be cached', async () => {
    const open = await request(app).get('/api/auth/registration');
    expect(open.status).toBe(200);
    expect(open.body).toEqual({ inviteRequired: false });
    expect(open.headers['cache-control']).toBe('public, max-age=300');

    const closed = await request(inviteApp).get('/api/auth/registration');
    expect(closed.body).toEqual({ inviteRequired: true });
  });

  it('is not needed when no code is configured', async () => {
    expect((await register(app)).status).toBe(201);
  });

  it('registers with the correct code', async () => {
    expect((await register(inviteApp, { inviteCode })).status).toBe(201);
  });

  it('gives a missing and a wrong code the same error, and creates no user', async () => {
    const missing = await register(inviteApp);
    const wrong = await register(inviteApp, { inviteCode: `${inviteCode}x` });

    for (const res of [missing, wrong]) {
      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        error: {
          code: 'INVALID_INVITE_CODE',
          message: 'A valid invite code is required to register',
        },
      });
      expect(getRefreshSetCookie(res)).toBeUndefined();
    }
    const rejected = await testDb
      .select()
      .from(users)
      .where(eq(users.email, `invite-${counter}@example.com`));
    expect(rejected).toHaveLength(0);
  });

  it('counts toward the strict auth rate limit', async () => {
    await testRedis.flushdb();
    const limited = buildTestApp({
      registrationInviteCode: inviteCode,
      authRateLimit: { limit: 1, windowMs: 60_000 },
    });

    expect((await register(limited, { inviteCode: 'guess-number-one' })).status).toBe(403);
    expect((await register(limited, { inviteCode: 'guess-number-two' })).status).toBe(429);
    // GET /registration has its own counter, so the page still loads.
    expect((await request(limited).get('/api/auth/registration')).status).toBe(200);
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with the right password (email case does not matter)', async () => {
    const { user, password } = await registerUser(app, { email: 'login@example.com' });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'Login@Example.com', password });

    expect(res.status).toBe(200);
    expect((res.body as { user: { id: string } }).user.id).toBe(user.id);
    expect(getRefreshSetCookie(res)).toBeDefined();
  });

  it('rejects a wrong password', async () => {
    await registerUser(app, { email: 'wrong@example.com' });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'wrong@example.com', password: 'not the password' });

    expect(res.status).toBe(401);
    expect(errorCode(res.body)).toBe('INVALID_CREDENTIALS');
    expect(getRefreshSetCookie(res)).toBeUndefined();
  });

  it('gives an unknown email exactly the same error as a wrong password', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: 'whatever123' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' },
    });
  });
});

describe('GET /api/auth/me', () => {
  it('returns the user and their organisations', async () => {
    const { accessToken, user } = await registerUser(app, { organizationName: 'Me Org' });

    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      user,
      organizations: [{ id: anyString, name: 'Me Org', slug: 'me-org', role: 'owner' }],
    });
  });

  it.each([
    ['no header', undefined],
    ['a non-bearer header', 'Basic abc'],
    ['an invalid token', 'Bearer not.a.token'],
  ])('rejects %s with 401', async (_label, header) => {
    const req = request(app).get('/api/auth/me');
    if (header) void req.set('Authorization', header);

    const res = await req;

    expect(res.status).toBe(401);
    expect(errorCode(res.body)).toBe('UNAUTHENTICATED');
  });
});

describe('POST /api/auth/refresh', () => {
  it('rotates: returns a new access token and a new cookie, and retires the old one', async () => {
    const { refreshCookie } = await registerUser(app);

    const res = await request(app).post('/api/auth/refresh').set('Cookie', refreshCookie);

    expect(res.status).toBe(200);
    const newCookie = getRefreshCookie(res);
    expect(newCookie).not.toBe(refreshCookie);

    const oldRow = await findTokenRow(refreshCookie);
    const newRow = await findTokenRow(newCookie);
    expect(oldRow!.revokedAt).not.toBeNull();
    expect(oldRow!.replacedBy).toBe(newRow!.id);
    expect(newRow!.revokedAt).toBeNull();

    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${(res.body as { accessToken: string }).accessToken}`);
    expect(me.status).toBe(200);
  });

  it('only stores a hash of the token, never the token itself', async () => {
    const { refreshCookie } = await registerUser(app);
    const raw = refreshCookie.split('=')[1]!;

    const rows = await testDb.select().from(refreshTokens);

    expect(rows.some((row) => row.tokenHash === raw)).toBe(false);
    expect(await findTokenRow(refreshCookie)).toBeDefined();
  });

  it('detects reuse of an old token and revokes the whole session family', async () => {
    const { user, refreshCookie: first } = await registerUser(app);
    const rotated = await request(app).post('/api/auth/refresh').set('Cookie', first);
    const second = getRefreshCookie(rotated);

    // Someone replays the first (already used) token...
    const replay = await request(app).post('/api/auth/refresh').set('Cookie', first);

    expect(replay.status).toBe(401);
    expect(errorCode(replay.body)).toBe('REFRESH_TOKEN_REUSED');
    expect(getRefreshSetCookie(replay)).toMatch(/pb_refresh=;/); // cookie cleared

    // ...so the legitimate newer token is dead too, and nothing is left active.
    const afterReuse = await request(app).post('/api/auth/refresh').set('Cookie', second);
    expect(afterReuse.status).toBe(401);

    const active = await testDb
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.userId, user.id));
    expect(active.every((row) => row.revokedAt !== null)).toBe(true);
  });

  it('rejects an expired token', async () => {
    const { refreshCookie } = await registerUser(app);
    const row = await findTokenRow(refreshCookie);
    await testDb
      .update(refreshTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(refreshTokens.id, row!.id));

    const res = await request(app).post('/api/auth/refresh').set('Cookie', refreshCookie);

    expect(res.status).toBe(401);
    expect(errorCode(res.body)).toBe('INVALID_REFRESH_TOKEN');
  });

  it('rejects a missing or unknown cookie', async () => {
    const missing = await request(app).post('/api/auth/refresh');
    const unknown = await request(app).post('/api/auth/refresh').set('Cookie', 'pb_refresh=nope');

    expect(missing.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(errorCode(unknown.body)).toBe('INVALID_REFRESH_TOKEN');
  });
});

describe('POST /api/auth/logout', () => {
  it('revokes the refresh token and clears the cookie', async () => {
    const { refreshCookie } = await registerUser(app);

    const res = await request(app).post('/api/auth/logout').set('Cookie', refreshCookie);

    expect(res.status).toBe(204);
    expect(getRefreshSetCookie(res)).toMatch(/pb_refresh=;/);
    expect((await findTokenRow(refreshCookie))!.revokedAt).not.toBeNull();
  });

  it('succeeds without a cookie', async () => {
    const res = await request(app).post('/api/auth/logout');

    expect(res.status).toBe(204);
  });
});

describe('auth rate limit', () => {
  // The counters live in Redis and earlier tests in this file already used them.
  beforeEach(async () => {
    await testRedis.flushdb();
  });

  it('returns 429 after too many login attempts', async () => {
    const limitedApp = buildTestApp({ authRateLimit: { limit: 2, windowMs: 60_000 } });
    const attempt = () =>
      request(limitedApp)
        .post('/api/auth/login')
        .send({ email: 'limit@example.com', password: 'whatever123' });

    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    const blocked = await attempt();

    expect(blocked.status).toBe(429);
    expect(errorCode(blocked.body)).toBe('RATE_LIMITED');
    expect(blocked.headers['ratelimit-policy']).toBeDefined();
  });
});
