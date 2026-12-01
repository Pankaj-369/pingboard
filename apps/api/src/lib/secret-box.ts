// Encryption at rest for secrets we must be able to read back (webhook signing secrets:
// we need the real value to sign each webhook, so a one-way hash won't do).
//
// AES-256-GCM: AES with a 256-bit key, in GCM mode, which also produces an
// authentication tag. Decrypting checks the tag, so a ciphertext that was changed in
// any way (or a wrong key) fails loudly instead of returning garbage.
//
// Stored format, all in one string so it fits the existing jsonb config:
//   enc:v<key version>:<iv>:<tag>:<ciphertext>      (iv, tag, ciphertext in base64url)
// The key version says which key encrypted it, so keys can be rotated: new values use
// the current key, older values are still readable with the previous keys until
// `npm run db:migrate` re-encrypts them.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Env } from '../config/env.js';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
// 96-bit IV, the size GCM is designed for. Random per encryption: reusing an IV with
// the same key would break GCM's security.
const IV_BYTES = 12;
const FORMAT = /^enc:v(\d+):([\w-]+):([\w-]+):([\w-]*)$/;

/**
 * A clearly fake key for development and tests only (it is in the source code, so it
 * protects nothing). Production refuses to start with it.
 */
export const DEV_ALERT_SECRET_KEY = Buffer.from('dev-only-alert-key-not-a-secret!').toString(
  'base64',
);

export interface SecretKeyring {
  /** Version written into every new ciphertext. */
  currentVersion: number;
  /** Every key we can decrypt with, by version. Includes the current key. */
  keys: ReadonlyMap<number, Buffer>;
}

export class SecretDecryptionError extends Error {
  override name = 'SecretDecryptionError';
}

/** Decodes a base64 key and checks it is exactly 32 bytes (256 bits). */
export function parseSecretKey(base64: string): Buffer {
  const key = Buffer.from(base64, 'base64');
  // Buffer.from ignores invalid characters, so also check the text round-trips.
  if (key.length !== KEY_BYTES || key.toString('base64') !== base64.replace(/=*$/, '=')) {
    throw new Error(`must be ${KEY_BYTES} bytes encoded as base64`);
  }
  return key;
}

/** "1:<base64>,2:<base64>" -> Map { 1 => key, 2 => key }. Throws on a malformed list. */
export function parsePreviousKeys(text: string): Map<number, Buffer> {
  const keys = new Map<number, Buffer>();
  for (const entry of text.split(',')) {
    const match = /^\s*(\d+):(\S+)\s*$/.exec(entry);
    if (!match) throw new Error('must look like "1:<base64 key>,2:<base64 key>"');
    keys.set(Number(match[1]), parseSecretKey(match[2]!));
  }
  return keys;
}

type KeyEnv = Pick<
  Env,
  'ALERT_SECRET_KEY' | 'ALERT_SECRET_KEY_VERSION' | 'ALERT_SECRET_PREVIOUS_KEYS'
>;

export function keyringFromEnv(env: KeyEnv): SecretKeyring {
  const keys = env.ALERT_SECRET_PREVIOUS_KEYS
    ? parsePreviousKeys(env.ALERT_SECRET_PREVIOUS_KEYS)
    : new Map<number, Buffer>();
  keys.set(env.ALERT_SECRET_KEY_VERSION, parseSecretKey(env.ALERT_SECRET_KEY));
  return { currentVersion: env.ALERT_SECRET_KEY_VERSION, keys };
}

/** The key version a stored value was encrypted with, or null if it isn't encrypted. */
export function keyVersionOf(stored: string): number | null {
  const match = FORMAT.exec(stored);
  return match ? Number(match[1]) : null;
}

export function encryptSecret(plaintext: string, keyring: SecretKeyring): string {
  const version = keyring.currentVersion;
  const key = keyring.keys.get(version)!;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  // The version is authenticated too (AAD), so it can't be edited to pick another key.
  cipher.setAAD(Buffer.from(`v${version}`));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['enc', `v${version}`, iv, tag, ciphertext]
    .map((part) => (Buffer.isBuffer(part) ? part.toString('base64url') : part))
    .join(':');
}

/** Throws SecretDecryptionError if the value is malformed, tampered with, or the key is wrong. */
export function decryptSecret(stored: string, keyring: SecretKeyring): string {
  const match = FORMAT.exec(stored);
  if (!match) throw new SecretDecryptionError('Value is not an encrypted secret');
  const [, version, iv, tag, ciphertext] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
  ];
  const key = keyring.keys.get(Number(version));
  if (!key) throw new SecretDecryptionError(`No key for version ${version}`);

  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(`v${version}`));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final(), // throws if the tag doesn't match
    ]).toString('utf8');
  } catch {
    throw new SecretDecryptionError('Secret could not be decrypted (wrong key or tampered value)');
  }
}
