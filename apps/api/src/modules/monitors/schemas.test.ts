import { describe, expect, it } from 'vitest';
import { createMonitorSchema, monitorSettingsSchema, updateMonitorSchema } from './schemas.js';

const valid = { name: 'Homepage', url: 'https://example.com' };

/** The paths of the fields that failed validation, e.g. ['timeoutMs']. */
const failedPaths = (input: unknown) => {
  const result = createMonitorSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
};

describe('createMonitorSchema', () => {
  it('fills in defaults for optional fields', () => {
    expect(createMonitorSchema.parse(valid)).toEqual({
      ...valid,
      method: 'GET',
      intervalSeconds: 60,
      timeoutMs: 10_000,
      expectedStatus: null,
      failureThreshold: 3,
      isPublic: false,
    });
  });

  it('trims the name and URL', () => {
    const parsed = createMonitorSchema.parse({ name: '  Api  ', url: '  https://api.test/x ' });

    expect(parsed).toMatchObject({ name: 'Api', url: 'https://api.test/x' });
  });

  it.each(['ftp://example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'example.com', ''])(
    'rejects the URL %j',
    (url) => {
      expect(failedPaths({ ...valid, url })).toContain('url');
    },
  );

  it.each([29, 3601, 60.5])('rejects intervalSeconds %s', (intervalSeconds) => {
    expect(failedPaths({ ...valid, intervalSeconds })).toContain('intervalSeconds');
  });

  it.each([999, 30_001])('rejects timeoutMs %s', (timeoutMs) => {
    expect(failedPaths({ ...valid, intervalSeconds: 3600, timeoutMs })).toContain('timeoutMs');
  });

  it('accepts the boundary values', () => {
    expect(failedPaths({ ...valid, intervalSeconds: 30, timeoutMs: 1000 })).toEqual([]);
    expect(failedPaths({ ...valid, intervalSeconds: 3600, timeoutMs: 30_000 })).toEqual([]);
  });

  it('requires the timeout to be shorter than the interval', () => {
    expect(failedPaths({ ...valid, intervalSeconds: 30, timeoutMs: 30_000 })).toEqual([
      'timeoutMs',
    ]);
  });

  it('rejects an unknown method and an out-of-range expected status', () => {
    expect(failedPaths({ ...valid, method: 'POST', expectedStatus: 600 })).toEqual([
      'method',
      'expectedStatus',
    ]);
  });

  it('ignores fields users may not set, like orgId and status', () => {
    const parsed = createMonitorSchema.parse({ ...valid, orgId: 'x', status: 'up' });

    expect(parsed).not.toHaveProperty('orgId');
    expect(parsed).not.toHaveProperty('status');
  });
});

describe('updateMonitorSchema', () => {
  it('accepts any single field', () => {
    expect(updateMonitorSchema.parse({ isPublic: true })).toEqual({ isPublic: true });
  });

  it('rejects an empty patch', () => {
    expect(updateMonitorSchema.safeParse({}).success).toBe(false);
  });
});

describe('monitorSettingsSchema (used to re-check merged updates)', () => {
  it('applies the timeout-below-interval rule', () => {
    const merged = {
      ...valid,
      method: 'GET',
      intervalSeconds: 30,
      timeoutMs: 30_000,
      expectedStatus: null,
      failureThreshold: 3,
      isPublic: false,
    };

    expect(monitorSettingsSchema.safeParse(merged).success).toBe(false);
  });
});
