import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { REDACT_PATHS } from './logger.js';

describe('logger redaction', () => {
  it('never writes a webhook secret, however the object is nested', () => {
    const lines: string[] = [];
    const log = pino({ redact: REDACT_PATHS }, { write: (line: string) => lines.push(line) });
    const secret = 'whsec_must-not-be-logged';

    log.info({ secret }, 'top level');
    log.info({ config: { url: 'https://x.example/', secret } }, 'config');
    log.info({ channel: { config: { secret } } }, 'channel');

    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).not.toContain(secret);
      expect(line).toContain('[Redacted]');
    }
  });
});
