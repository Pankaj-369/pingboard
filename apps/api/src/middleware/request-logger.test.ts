import { describe, expect, it } from 'vitest';
import { redactAccessToken } from './request-logger.js';

describe('redactAccessToken', () => {
  it('hides the access_token query parameter and keeps the rest of the URL', () => {
    expect(redactAccessToken('/api/orgs/o1/events?access_token=eyJ.abc.def')).toBe(
      '/api/orgs/o1/events?access_token=[REDACTED]',
    );
    expect(redactAccessToken('/x?a=1&access_token=secret&b=2')).toBe(
      '/x?a=1&access_token=[REDACTED]&b=2',
    );
    expect(redactAccessToken('/api/orgs/o1/monitors')).toBe('/api/orgs/o1/monitors');
  });
});
