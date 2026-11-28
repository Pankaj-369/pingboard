import { describe, expect, it } from 'vitest';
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
    });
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
});
