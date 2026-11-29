// HMAC-SHA256 signatures for outgoing webhooks, so a receiver can prove a request really
// came from Pingboard and wasn't changed or replayed.
//
// Each webhook channel has its own random secret, shown to the user once. We send:
//   X-Pingboard-Timestamp: <unix seconds>
//   X-Pingboard-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>
// The timestamp is part of what's signed, so an attacker can't take an old request and
// resend it with a fresh timestamp; receivers reject timestamps that are too old.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'x-pingboard-signature';
export const TIMESTAMP_HEADER = 'x-pingboard-timestamp';

/** How old a signed request may be before receivers should reject it (replay window). */
export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/** A new channel secret: 256 random bits. The prefix makes it recognisable in config files. */
export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

export function signWebhook(secret: string, timestamp: string, body: string): string {
  const hmac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `sha256=${hmac}`;
}

export interface VerifyWebhookInput {
  secret: string;
  /** The raw request body, exactly as received (re-serialised JSON would not match). */
  body: string;
  timestamp: string | undefined;
  signature: string | undefined;
  /** Current time in ms; injectable for tests. */
  now?: number;
  toleranceSeconds?: number;
}

/**
 * What a receiver runs: true only if the signature matches and the timestamp is recent.
 * Exported so the docs and tests show exactly how to verify our webhooks.
 */
export function verifyWebhookSignature({
  secret,
  body,
  timestamp,
  signature,
  now = Date.now(),
  toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS,
}: VerifyWebhookInput): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > toleranceSeconds) return false;

  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const received = Buffer.from(signature);
  // timingSafeEqual takes as long whether the first or the last byte differs, so an
  // attacker can't guess the signature byte by byte from response times. It needs
  // equal lengths, and a length mismatch is a plain "no".
  return expected.length === received.length && timingSafeEqual(expected, received);
}
