import { describe, expect, it } from 'vitest';
import { DEV_ALERT_SECRET_KEY } from '../lib/secret-box.js';
import { parseEnv } from './env.js';

const required = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
};

describe('parseEnv', () => {
  it('applies defaults when optional variables are missing', () => {
    expect(parseEnv(required)).toEqual({
      ...required,
      NODE_ENV: 'development',
      PORT: 3000,
      LOG_LEVEL: 'info',
      ALLOW_PRIVATE_TARGETS: false,
      SMTP_HOST: undefined,
      SMTP_PORT: 587,
      SMTP_SECURE: false,
      SMTP_USER: undefined,
      SMTP_PASS: undefined,
      SMTP_FROM: 'Pingboard <alerts@pingboard.local>',
      ALERT_SECRET_KEY: DEV_ALERT_SECRET_KEY,
      ALERT_SECRET_KEY_VERSION: 1,
      ALERT_SECRET_PREVIOUS_KEYS: undefined,
      TRUST_PROXY: 0,
      METRICS_TOKEN: undefined,
      WORKER_METRICS_PORT: 9464,
      REGISTRATION_INVITE_CODE: undefined,
    });
  });

  it('treats blank SMTP settings (e.g. `SMTP_HOST=` in .env) as not set', () => {
    const env = parseEnv({ ...required, SMTP_HOST: '', SMTP_USER: '  ', SMTP_PASS: '' });

    expect(env).toMatchObject({ SMTP_HOST: undefined, SMTP_USER: undefined, SMTP_PASS: undefined });
  });

  it('reads the SMTP settings', () => {
    const env = parseEnv({
      ...required,
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
    });

    expect(env).toMatchObject({ SMTP_HOST: 'smtp.example.com', SMTP_PORT: 465, SMTP_SECURE: true });
  });

  it('coerces PORT from a string', () => {
    expect(parseEnv({ ...required, PORT: '8080' }).PORT).toBe(8080);
  });

  it('requires the database and Redis URLs', () => {
    const parse = () => parseEnv({});

    expect(parse).toThrow(/at DATABASE_URL/);
    expect(parse).toThrow(/at REDIS_URL/);
  });

  it('rejects a JWT secret shorter than 32 characters', () => {
    expect(() => parseEnv({ ...required, JWT_ACCESS_SECRET: 'too-short' })).toThrow(
      /at JWT_ACCESS_SECRET/,
    );
  });

  it('rejects a URL with the wrong protocol', () => {
    expect(() => parseEnv({ ...required, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /at DATABASE_URL/,
    );
  });

  it('throws a readable error naming every bad variable', () => {
    const parse = () => parseEnv({ ...required, PORT: 'not-a-number', NODE_ENV: 'staging' });

    expect(parse).toThrow(/Invalid environment variables/);
    expect(parse).toThrow(/at PORT/);
    expect(parse).toThrow(/at NODE_ENV/);
  });

  it('parses ALLOW_PRIVATE_TARGETS as a boolean', () => {
    expect(parseEnv({ ...required, ALLOW_PRIVATE_TARGETS: 'true' }).ALLOW_PRIVATE_TARGETS).toBe(
      true,
    );
  });

  it('refuses ALLOW_PRIVATE_TARGETS=true in production', () => {
    expect(() =>
      parseEnv({ ...required, NODE_ENV: 'production', ALLOW_PRIVATE_TARGETS: 'true' }),
    ).toThrow(/at ALLOW_PRIVATE_TARGETS/);
  });

  describe('ALERT_SECRET_KEY', () => {
    const realKey = Buffer.alloc(32, 7).toString('base64');
    const production = { ...required, NODE_ENV: 'production', METRICS_TOKEN: 'm'.repeat(32) };

    it('accepts a 32-byte base64 key', () => {
      expect(parseEnv({ ...production, ALERT_SECRET_KEY: realKey }).ALERT_SECRET_KEY).toBe(realKey);
    });

    it('is required in production', () => {
      expect(() => parseEnv(production)).toThrow(/at ALERT_SECRET_KEY/);
    });

    it('refuses the development key in production', () => {
      expect(() => parseEnv({ ...production, ALERT_SECRET_KEY: DEV_ALERT_SECRET_KEY })).toThrow(
        /at ALERT_SECRET_KEY/,
      );
    });

    it.each([
      ['too short', Buffer.alloc(16).toString('base64')],
      ['not base64', 'not a key at all, but 44 characters long....'],
    ])('refuses a key that is %s', (_label, key) => {
      expect(() => parseEnv({ ...required, ALERT_SECRET_KEY: key })).toThrow(/32 bytes/);
    });

    it('validates the previous keys list', () => {
      expect(() =>
        parseEnv({ ...required, ALERT_SECRET_PREVIOUS_KEYS: `1:${realKey}, 2:${realKey}` }),
      ).not.toThrow();
      expect(() => parseEnv({ ...required, ALERT_SECRET_PREVIOUS_KEYS: realKey })).toThrow(
        /at ALERT_SECRET_PREVIOUS_KEYS/,
      );
    });
  });

  it('reads TRUST_PROXY as a hop count', () => {
    expect(parseEnv({ ...required, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
  });

  describe('METRICS_TOKEN', () => {
    const production = {
      ...required,
      NODE_ENV: 'production',
      ALERT_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
    };

    it('is optional in development (blank counts as unset)', () => {
      expect(parseEnv({ ...required, METRICS_TOKEN: '' }).METRICS_TOKEN).toBeUndefined();
    });

    it('is required in production', () => {
      expect(() => parseEnv(production)).toThrow(/at METRICS_TOKEN/);
      expect(parseEnv({ ...production, METRICS_TOKEN: 't'.repeat(24) }).METRICS_TOKEN).toBe(
        't'.repeat(24),
      );
    });

    it('must be long enough to be hard to guess', () => {
      expect(() => parseEnv({ ...required, METRICS_TOKEN: 'short' })).toThrow(/24 characters/);
    });
  });

  describe('REGISTRATION_INVITE_CODE', () => {
    it('is optional (blank counts as unset)', () => {
      expect(
        parseEnv({ ...required, REGISTRATION_INVITE_CODE: ' ' }).REGISTRATION_INVITE_CODE,
      ).toBeUndefined();
    });

    it('must be at least 12 characters when set', () => {
      expect(() => parseEnv({ ...required, REGISTRATION_INVITE_CODE: 'short-code' })).toThrow(
        /12 characters/,
      );
      expect(
        parseEnv({ ...required, REGISTRATION_INVITE_CODE: 'c'.repeat(12) })
          .REGISTRATION_INVITE_CODE,
      ).toBe('c'.repeat(12));
    });
  });
});
