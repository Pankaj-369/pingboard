import { eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { memberships, organizations, users } from '../../db/schema.js';
import { isUniqueViolation } from '../../lib/db-errors.js';
import { AppError } from '../../lib/errors.js';
import { hashPassword, verifyAgainstDummyHash, verifyPassword } from '../../lib/password.js';
import { createOrganization } from '../orgs/service.js';
import { signAccessToken } from './access-token.js';
import {
  issueRefreshToken,
  revokeRefreshToken,
  rotateRefreshToken,
  type IssuedRefreshToken,
} from './refresh-tokens.js';
import type { LoginInput, RegisterInput } from './schemas.js';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
}

/** What a successful register/login/refresh hands back to the route. */
export interface Session {
  user: PublicUser;
  accessToken: string;
  refreshToken: IssuedRefreshToken;
}

const publicUserColumns = { id: users.id, email: users.email, name: users.name };

async function startSession(db: Database, user: PublicUser): Promise<Session> {
  const [accessToken, refreshToken] = await Promise.all([
    signAccessToken(user.id),
    issueRefreshToken(db, user.id),
  ]);
  return { user, accessToken, refreshToken };
}

/** Creates the user, their organisation and an owner membership, all or nothing. */
export async function register(db: Database, input: RegisterInput): Promise<Session> {
  // Hash before opening the transaction: it takes ~200 ms and needs no DB access.
  const passwordHash = await hashPassword(input.password);

  let user: PublicUser;
  try {
    user = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({ email: input.email, passwordHash, name: input.name })
        .returning(publicUserColumns);
      const org = await createOrganization(tx, input.organizationName);
      await tx.insert(memberships).values({ userId: created!.id, orgId: org.id, role: 'owner' });
      return created!;
    });
  } catch (error) {
    if (isUniqueViolation(error, 'users_email_lower_unique')) {
      throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    }
    throw error;
  }

  return startSession(db, user);
}

export async function login(db: Database, input: LoginInput): Promise<Session> {
  // lower(email) matches the expression index, so this is an index lookup.
  const [user] = await db
    .select({ ...publicUserColumns, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(sql`lower(${users.email})`, input.email));

  const valid = user
    ? await verifyPassword(input.password, user.passwordHash)
    : await verifyAgainstDummyHash(input.password);

  // Same error for "no such email" and "wrong password", so the API can't be used
  // to find out who has an account.
  if (!user || !valid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }

  return startSession(db, { id: user.id, email: user.email, name: user.name });
}

export type RefreshOutcome =
  | { kind: 'refreshed'; session: Session }
  | { kind: 'reused'; userId: string }
  | { kind: 'invalid' };

export async function refresh(db: Database, rawToken: string): Promise<RefreshOutcome> {
  const result = await rotateRefreshToken(db, rawToken);
  if (result.kind !== 'rotated') return result;

  const [user] = await db.select(publicUserColumns).from(users).where(eq(users.id, result.userId));
  if (!user) return { kind: 'invalid' };

  const accessToken = await signAccessToken(user.id);
  return { kind: 'refreshed', session: { user, accessToken, refreshToken: result.next } };
}

export async function logout(db: Database, rawToken: string): Promise<void> {
  await revokeRefreshToken(db, rawToken);
}

export interface Me {
  user: PublicUser;
  organizations: { id: string; name: string; slug: string; role: 'owner' | 'admin' | 'member' }[];
}

export async function getMe(db: Database, userId: string): Promise<Me> {
  const [user] = await db.select(publicUserColumns).from(users).where(eq(users.id, userId));
  // The token was valid but the account is gone (deleted since it was issued).
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Account no longer exists');

  const orgs = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(eq(memberships.userId, userId))
    .orderBy(organizations.name);

  return { user, organizations: orgs };
}
