import bcrypt from 'bcrypt';
import { BCRYPT_COST } from '../config/constants.js';

/** bcrypt includes a random salt and the cost in the hash string itself. */
export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// Computed once at startup (in the background), not on first use: otherwise the
// first unknown-email login would take twice as long and give the game away.
const dummyHash = hashPassword('dummy-password-for-timing');

/**
 * Burns the same time as a real password check. Called when a login names an email
 * that doesn't exist, so response times don't reveal which emails have accounts.
 */
export async function verifyAgainstDummyHash(password: string): Promise<false> {
  await bcrypt.compare(password, await dummyHash);
  return false;
}
