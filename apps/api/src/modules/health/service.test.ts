import { describe, expect, it } from 'vitest';
import { checkReadiness } from './service.js';

const ok = () => Promise.resolve();
const fail = () => Promise.reject(new Error('down'));
const hang = () => new Promise<never>(() => {});

describe('checkReadiness', () => {
  it('is ready when every check passes', async () => {
    expect(await checkReadiness({ database: ok, redis: ok })).toEqual({
      ready: true,
      checks: { database: 'ok', redis: 'ok' },
    });
  });

  it('is not ready when any check fails, and reports which one', async () => {
    expect(await checkReadiness({ database: ok, redis: fail })).toEqual({
      ready: false,
      checks: { database: 'ok', redis: 'error' },
    });
  });

  it('treats a check that never answers as failed after the timeout', async () => {
    const report = await checkReadiness({ database: hang }, 20);

    expect(report).toEqual({ ready: false, checks: { database: 'error' } });
  });
});
