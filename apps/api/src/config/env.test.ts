import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

describe('parseEnv', () => {
  it('applies defaults when variables are missing', () => {
    expect(parseEnv({})).toEqual({ NODE_ENV: 'development', PORT: 3000, LOG_LEVEL: 'info' });
  });

  it('coerces PORT from a string', () => {
    expect(parseEnv({ PORT: '8080' }).PORT).toBe(8080);
  });

  it('throws a readable error naming every bad variable', () => {
    const parse = () => parseEnv({ PORT: 'not-a-number', NODE_ENV: 'staging' });

    expect(parse).toThrow(/Invalid environment variables/);
    expect(parse).toThrow(/at PORT/);
    expect(parse).toThrow(/at NODE_ENV/);
  });
});
