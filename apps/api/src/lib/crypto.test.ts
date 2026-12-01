import { describe, expect, it } from 'vitest';
import { tokensMatch } from './crypto.js';

describe('tokensMatch', () => {
  const secret = 'invite-code-0123456789';

  it('matches only the exact same string', () => {
    expect(tokensMatch(secret, secret)).toBe(true);
    expect(tokensMatch(secret, secret.toUpperCase())).toBe(false);
    expect(tokensMatch(secret, `${secret} `)).toBe(false);
  });

  it('compares strings of different lengths without throwing', () => {
    // timingSafeEqual alone throws on unequal lengths; the hashing step avoids that.
    expect(tokensMatch(secret, `${secret}x`)).toBe(false);
    expect(tokensMatch('', secret)).toBe(false);
    expect(tokensMatch('a', 'a'.repeat(10_000))).toBe(false);
  });
});
