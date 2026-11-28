import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // No defaults: connecting to the wrong database by accident is worse than not starting.
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  // Signs access tokens (HS256). Anyone with this value can forge a login, so it must
  // be long and random: 32+ characters, e.g. 48 random bytes in base64url.
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validates a set of environment variables. Pure, so it can be unit-tested
 * without touching process.env.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

// Load the repo-root .env in local development. Variables already set in the real
// environment win over the file, and a missing file is fine (CI and Docker set vars
// directly). The relative path works from both src/config and dist/config.
function loadDotEnvFile(): void {
  try {
    process.loadEnvFile(new URL('../../../../.env', import.meta.url));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function loadEnv(): Env {
  loadDotEnvFile();
  try {
    return parseEnv(process.env);
  } catch (error) {
    // Fail fast: a misconfigured server should not start at all.
    console.error((error as Error).message);
    process.exit(1);
  }
}

export const env = loadEnv();
