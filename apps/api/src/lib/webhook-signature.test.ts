import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  generateWebhookSecret,
  signWebhook,
  verifyWebhookSignature,
  type VerifyWebhookInput,
} from './webhook-signature.js';

const secret = 'whsec_test-secret';
const body = JSON.stringify({ event: 'incident.opened', text: 'API is down' });
const now = Date.UTC(2026, 0, 1, 12, 0, 0);
const timestamp = String(now / 1000);

const valid = (): VerifyWebhookInput => ({
  secret,
  body,
  timestamp,
  signature: signWebhook(secret, timestamp, body),
  now,
});

describe('signWebhook', () => {
  it('is HMAC-SHA256 of "<timestamp>.<body>", hex, with a sha256= prefix', () => {
    // Computed independently, the way a receiver in any language would.
    const expected = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

    expect(signWebhook(secret, timestamp, body)).toBe(`sha256=${expected}`);
  });
});

describe('verifyWebhookSignature', () => {
  it('accepts a correctly signed, recent request', () => {
    expect(verifyWebhookSignature(valid())).toBe(true);
  });

  it('rejects a changed body', () => {
    expect(verifyWebhookSignature({ ...valid(), body: body.replace('down', 'up') })).toBe(false);
  });

  it('rejects a signature made with another secret', () => {
    const forged = signWebhook('whsec_other', timestamp, body);
    expect(verifyWebhookSignature({ ...valid(), signature: forged })).toBe(false);
  });

  it('rejects an old request replayed with a new timestamp', () => {
    // The signature covers the timestamp, so swapping it in breaks the signature.
    expect(verifyWebhookSignature({ ...valid(), timestamp: String(now / 1000 + 60) })).toBe(false);
  });

  it('rejects a correctly signed request older than the tolerance (replay)', () => {
    expect(verifyWebhookSignature({ ...valid(), now: now + 6 * 60_000 })).toBe(false);
    expect(verifyWebhookSignature({ ...valid(), now: now + 4 * 60_000 })).toBe(true);
  });

  it.each([
    ['missing signature', { signature: undefined }],
    ['missing timestamp', { timestamp: undefined }],
    ['non-numeric timestamp', { timestamp: 'yesterday' }],
    ['truncated signature', { signature: 'sha256=abc' }],
  ])('rejects a %s', (_label, overrides) => {
    expect(verifyWebhookSignature({ ...valid(), ...overrides })).toBe(false);
  });
});

describe('generateWebhookSecret', () => {
  it('returns a new 256-bit secret each time', () => {
    const a = generateWebhookSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(generateWebhookSecret()).not.toBe(a);
  });
});
