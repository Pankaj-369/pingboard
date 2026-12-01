import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  keyringFromEnv,
  keyVersionOf,
  SecretDecryptionError,
  type SecretKeyring,
} from './secret-box.js';

const keyA = Buffer.alloc(32, 1).toString('base64');
const keyB = Buffer.alloc(32, 2).toString('base64');
const ringA = keyringFromEnv({
  ALERT_SECRET_KEY: keyA,
  ALERT_SECRET_KEY_VERSION: 1,
  ALERT_SECRET_PREVIOUS_KEYS: undefined,
});
const secret = 'whsec_super-secret-value';

/** Flips one character of the base64url part at `index` (2 = iv, 3 = tag, 4 = ciphertext). */
function tamper(stored: string, index: number): string {
  const parts = stored.split(':');
  const part = parts[index]!;
  parts[index] = (part[0] === 'A' ? 'B' : 'A') + part.slice(1);
  return parts.join(':');
}

describe('encryptSecret / decryptSecret', () => {
  it('round-trips, and the stored value does not contain the plaintext', () => {
    const stored = encryptSecret(secret, ringA);

    expect(stored).toMatch(/^enc:v1:/);
    expect(stored).not.toContain('super-secret');
    expect(decryptSecret(stored, ringA)).toBe(secret);
  });

  it('uses a fresh IV every time, so equal secrets give different ciphertexts', () => {
    expect(encryptSecret(secret, ringA)).not.toBe(encryptSecret(secret, ringA));
  });

  it.each([
    ['IV', 2],
    ['auth tag', 3],
    ['ciphertext', 4],
  ])('rejects a tampered %s', (_label, index) => {
    const stored = encryptSecret(secret, ringA);

    expect(() => decryptSecret(tamper(stored, index), ringA)).toThrow(SecretDecryptionError);
  });

  it('rejects an edited key version (it is authenticated)', () => {
    const both: SecretKeyring = {
      currentVersion: 1,
      keys: new Map([
        [1, Buffer.alloc(32, 1)],
        [2, Buffer.alloc(32, 1)],
      ]),
    };
    const stored = encryptSecret(secret, both).replace('enc:v1:', 'enc:v2:');

    expect(() => decryptSecret(stored, both)).toThrow(SecretDecryptionError);
  });

  it('fails with the wrong key', () => {
    const ringB = keyringFromEnv({
      ALERT_SECRET_KEY: keyB,
      ALERT_SECRET_KEY_VERSION: 1,
      ALERT_SECRET_PREVIOUS_KEYS: undefined,
    });

    expect(() => decryptSecret(encryptSecret(secret, ringA), ringB)).toThrow(SecretDecryptionError);
  });

  it('refuses a plaintext value', () => {
    expect(() => decryptSecret(secret, ringA)).toThrow(SecretDecryptionError);
  });
});

describe('key rotation', () => {
  // Key B is now current (version 2); key A is kept as version 1 to read old values.
  const rotated = keyringFromEnv({
    ALERT_SECRET_KEY: keyB,
    ALERT_SECRET_KEY_VERSION: 2,
    ALERT_SECRET_PREVIOUS_KEYS: `1:${keyA}`,
  });

  it('reads values encrypted with a previous key and writes new ones with the current key', () => {
    const old = encryptSecret(secret, ringA);

    expect(decryptSecret(old, rotated)).toBe(secret);
    expect(keyVersionOf(encryptSecret(secret, rotated))).toBe(2);
  });

  it('cannot read a version it has no key for', () => {
    const onlyB = keyringFromEnv({
      ALERT_SECRET_KEY: keyB,
      ALERT_SECRET_KEY_VERSION: 2,
      ALERT_SECRET_PREVIOUS_KEYS: undefined,
    });

    expect(() => decryptSecret(encryptSecret(secret, ringA), onlyB)).toThrow(
      /No key for version 1/,
    );
  });
});

describe('keyVersionOf', () => {
  it('is null for plaintext and the version for ciphertext', () => {
    expect(keyVersionOf('whsec_abc')).toBeNull();
    expect(keyVersionOf(encryptSecret(secret, ringA))).toBe(1);
  });
});
